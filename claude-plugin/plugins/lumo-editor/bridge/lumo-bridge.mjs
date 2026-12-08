#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// The Lumo bridge: Claude Code starts this as a stdio MCP server; it passes
// every message on to the Lumo editor's own MCP server (HTTP, 127.0.0.1 only)
// and passes the answers back.
//
// Why a bridge: the editor's server wants the secret key from the editor's
// settings file (agent.json in its profile folder). A plugin's settings cannot
// read a file, so this script reads the key itself, on every request (a renewed
// key works at once), and never prints it.
//
// Which copy: the installed app ("Lumo", port 47810) or the copy run from the
// source ("Lumo Dev", port 47811), whichever is listening; LUMO_PROFILE and
// LUMO_PORT choose one by hand.

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'

const COPIES = [
  { profile: 'Lumo', port: 47810 },
  { profile: 'Lumo Dev', port: 47811 }
]
if (process.env.LUMO_PROFILE || process.env.LUMO_PORT) {
  COPIES.unshift({ profile: process.env.LUMO_PROFILE || 'Lumo', port: Number(process.env.LUMO_PORT) || 47810 })
}

function profileDir(name) {
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', name)
  if (process.platform === 'win32') return join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), name)
  return join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), name)
}

function tokenOf(copy) {
  try {
    const s = JSON.parse(readFileSync(join(profileDir(copy.profile), 'agent.json'), 'utf8'))
    return typeof s.token === 'string' && s.token ? s.token : null
  } catch {
    return null
  }
}

const HERE = dirname(fileURLToPath(import.meta.url))
const VIDEO_EXT = /\.(mp4|mov|m4v|webm|mkv|avi|mts|m2ts|3gp)$/i

/** How to start the editor: LUMO_APP (an .app, an executable or a source
 *  folder), the installed app, or the source folder this plugin sits in. */
function launcher() {
  const own = (p) => {
    if (!p) return null
    if (p.endsWith('.app')) {
      const exe = join(p, 'Contents', 'MacOS', 'Lumo')
      return existsSync(exe) ? { cmd: exe, args: [] } : null
    }
    if (existsSync(join(p, 'package.json')) && existsSync(join(p, 'out', 'main', 'index.js'))) {
      const mac = join(p, 'node_modules', 'electron', 'dist', 'Electron.app', 'Contents', 'MacOS', 'Electron')
      const win = join(p, 'node_modules', 'electron', 'dist', 'electron.exe')
      const lin = join(p, 'node_modules', 'electron', 'dist', 'electron')
      const exe = [mac, win, lin].find((x) => existsSync(x))
      return exe ? { cmd: exe, args: [p] } : null
    }
    return existsSync(p) && statSync(p).isFile() ? { cmd: p, args: [] } : null
  }
  return own(process.env.LUMO_APP) ?? own('/Applications/Lumo.app') ?? own(join(homedir(), 'Applications', 'Lumo.app')) ?? own(resolve(HERE, '..', '..', '..', '..'))
}

/** The tools the editor gave last time, so they are there while it is closed. */
const CACHE = join(homedir(), '.cache', 'lumo-editor', 'tools.json')
const readCache = () => { try { return JSON.parse(readFileSync(CACHE, 'utf8')) } catch { return null } }
const writeCache = (tools) => { try { mkdirSync(dirname(CACHE), { recursive: true }); writeFileSync(CACHE, JSON.stringify(tools)) } catch { /* not kept: fine */ } }

const OPEN_TOOL = {
  name: 'open_video',
  description: 'Open a video file in the Lumo editor to edit it (starts Lumo when it is closed). Its project is kept beside it in <folder>/lumo/<name>.snipp, so opening the same video again brings back the same edit and notes. Call this first when the user asks to edit a video; then call project.',
  inputSchema: { type: 'object', properties: { path: { type: 'string', description: 'The video file: absolute, or relative to the current folder' } }, required: ['path'], additionalProperties: false }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function openVideo(id, args) {
  const raw = typeof args?.path === 'string' ? args.path.trim() : ''
  const file = raw ? (isAbsolute(raw) ? raw : resolve(process.cwd(), raw)) : ''
  const done = (text, isError = false) => write({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], isError } })
  if (!file || !existsSync(file) || !statSync(file).isFile()) return done(`No video file at ${file || '(no path given)'}.`, true)
  if (!VIDEO_EXT.test(file)) return done(`${file} is not a video file Lumo opens (mp4, mov, m4v, webm, mkv…).`, true)
  const app = launcher()
  if (!app) return done('Lumo is not installed where the plugin looks (/Applications/Lumo.app, or the source folder with a build). Set LUMO_APP to its path.', true)
  // A running Lumo gets the video from this second start (it hands it over and quits).
  const child = spawn(app.cmd, [...app.args, `--edit-video=${file}`], { detached: true, stdio: 'ignore' })
  child.unref()
  const hadTools = !!readCache()
  // Lumo is up when its server takes a new session (up to a minute and a half).
  let up = false
  for (let i = 0; i < 90 && !up; i++) {
    try { await startSession(); up = true } catch { await sleep(1000) }
  }
  if (!up) return done(OFF, true)
  await sleep(2500) // the window puts the video on the timeline and saves its project
  const project = join(dirname(file), 'lumo', file.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '') + '.snipp')
  done(`Opened ${file} in Lumo. Its project: ${project}. Now call project to read it.`)
  if (!hadTools) write({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })
}

const OFF = 'Lumo is not reachable. Open the Lumo editor and turn on "Agent access" in its top bar, then run /mcp and reconnect "lumo".'

let copy = null // the copy that answered last
let session = null // the editor's Mcp-Session-Id
let initMessage = null // the client's initialize, to start a new session after the editor restarts
let ready = null // a promise while initialize is in flight

const write = (msg) => process.stdout.write(JSON.stringify(msg) + '\n')
const fail = (id, message) => {
  if (id !== undefined && id !== null) write({ jsonrpc: '2.0', id, error: { code: -32000, message } })
}

/** One POST to a copy; the parsed messages of its answer. */
async function post(target, body, withSession = true) {
  const token = tokenOf(target)
  if (!token) throw Object.assign(new Error('no key'), { code: 'NOKEY' })
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` }
  if (withSession && session) headers['Mcp-Session-Id'] = session
  const res = await fetch(`http://127.0.0.1:${target.port}/mcp`, { method: 'POST', headers, body: JSON.stringify(body) })
  const sid = res.headers.get('mcp-session-id')
  if (sid) session = sid
  const text = await res.text()
  if (res.status === 404 && withSession && session) throw Object.assign(new Error('session gone'), { code: 'SESSION' })
  if (!text.trim()) return { status: res.status, messages: [] }
  if ((res.headers.get('content-type') || '').includes('text/event-stream')) {
    const messages = []
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith('data:')) {
        try { messages.push(JSON.parse(line.slice(5).trim())) } catch { /* not a message */ }
      }
    }
    return { status: res.status, messages }
  }
  try {
    const parsed = JSON.parse(text)
    return { status: res.status, messages: Array.isArray(parsed) ? parsed : [parsed] }
  } catch {
    return { status: res.status, messages: [], text }
  }
}

/** Sends to the copy that is listening (the last one first). */
async function send(body, withSession = true) {
  const order = copy ? [copy, ...COPIES.filter((c) => c !== copy)] : COPIES
  let last = null
  for (const target of order) {
    try {
      const out = await post(target, body, withSession)
      copy = target
      return out
    } catch (e) {
      if (e.code === 'SESSION') throw e
      last = e
    }
  }
  throw last ?? new Error('unreachable')
}

/** A new session with the editor (it restarted, or a first start). */
async function startSession() {
  session = null
  const out = await send(initMessage, false)
  await send({ jsonrpc: '2.0', method: 'notifications/initialized' }).catch(() => undefined)
  return out
}

async function handle(msg) {
  const isRequest = msg.id !== undefined && msg.id !== null && typeof msg.method === 'string'
  if (msg.method === 'initialize') {
    initMessage = msg
    ready = startSession()
    const local = {
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: msg.params?.protocolVersion ?? '2025-06-18',
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: 'lumo', title: 'Lumo', version: 'bridge' },
        instructions: 'The Lumo video editor. To edit a video, call open_video with its path first (it starts Lumo), then project. Times are timeline seconds. Edits gather in a draft the user accepts. Never render or export.'
      }
    }
    try {
      const out = await ready
      const init = out.messages.find((m) => m.id === msg.id && m.result)
      if (init) {
        init.result.capabilities = { ...(init.result.capabilities ?? {}), tools: { ...(init.result.capabilities?.tools ?? {}), listChanged: true } }
        init.result.instructions = `${init.result.instructions ?? ''} To open another video, call open_video with its path.`.trim()
        write(init)
      } else write(local)
    } catch {
      session = null
      write(local) // Lumo is closed: open_video starts it
    } finally {
      ready = null
    }
    return
  }
  if (msg.method === 'notifications/initialized') return // sent with the session above
  if (ready) await ready.catch(() => undefined)
  if (msg.method === 'tools/call' && msg.params?.name === OPEN_TOOL.name) return openVideo(msg.id, msg.params.arguments)
  if (msg.method === 'tools/list') {
    let tools = null
    try {
      if (!session && initMessage) await startSession()
      const out = await send(msg)
      tools = out.messages.find((m) => m.id === msg.id)?.result?.tools ?? null
      if (tools) writeCache(tools)
    } catch { /* closed: the tools of last time */ }
    tools ??= readCache() ?? []
    write({ jsonrpc: '2.0', id: msg.id, result: { tools: [OPEN_TOOL, ...tools] } })
    return
  }
  try {
    if (!session && initMessage) await startSession().catch(() => undefined)
    let out
    try {
      out = await send(msg)
    } catch (e) {
      if (e.code !== 'SESSION' || !initMessage) throw e
      await startSession() // the editor restarted: a new session, then once more
      out = await send(msg)
    }
    for (const m of out.messages) write(m)
    if (isRequest && !out.messages.length) fail(msg.id, out.text ? `Lumo answered: ${out.text.slice(0, 300)}` : OFF)
  } catch {
    if (isRequest) fail(msg.id, OFF)
  }
}

const rl = createInterface({ input: process.stdin })
rl.on('line', (line) => {
  if (!line.trim()) return
  let msg
  try { msg = JSON.parse(line) } catch { return }
  const batch = Array.isArray(msg) ? msg : [msg]
  for (const m of batch) void handle(m) // concurrent: a long `wait` does not hold the others
})
rl.on('close', () => process.exit(0))
