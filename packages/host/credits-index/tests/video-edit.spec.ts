/** Local editor safety and keyless real-binary assembly checks. */

import PersistedSessionDataService from '@deepseek-ai/dsh-session-data-persisted'
import { mediaSession } from './fixtures/session.ts'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalFileSystem from '@deepseek-ai/dsh-fs-local'
import LocalSandbox from '@deepseek-ai/dsh-sandbox-local'
import SandboxPolicyService from '@deepseek-ai/dsh-sandbox-policy'
import SessionProjectionRegistry from '@deepseek-ai/dsh-session-projection'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import { SessionId } from '@deepseek-ai/dsh-session'
import { SandboxProvider } from '@deepseek-ai/dsh-sandbox'
import type { ConfinedArgv, SandboxMode, SandboxPolicy } from '@deepseek-ai/dsh-sandbox'
import type { SubprocessHandle } from '@deepseek-ai/dsh-subprocess'
import { expect, it, vi } from 'vitest'
import { createVideoEditor, VideoEditError } from '../src/video-edit.ts'
import type { VideoEditorOptions } from '../src/video-edit.ts'
import { Config } from '../src/index.ts'
import { videoProjectFailure } from '../src/video-project.ts'

async function fixture(mode: SandboxMode, finish: (callback: () => Promise<void>) => void, runtimeRoot = '/missing-video-runtime') {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-video-edit-'))
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  const ctx = new Context()
  await ctx.plugin(PersistedSessionDataService)
  const fibers: Awaited<ReturnType<Context['plugin']>>[] = []
  finish(async () => {
    for (const fiber of fibers.reverse()) await fiber.dispose()
    await rm(directory, { recursive: true, force: true })
  })
  fibers.push(await ctx.plugin(SessionProjectionRegistry))
  fibers.push(await ctx.plugin(SandboxPolicyService, { mode, workspaceRoot: workspace }))
  fibers.push(await ctx.plugin(LocalFileSystem, { cwd: workspace }))
  fibers.push(await ctx.plugin(LocalSubprocessRuntime))
  const options: VideoEditorOptions = { session: mediaSession(SessionId('video-edit-fixture')), workspaceRoot: workspace,
    runtimeRoot, width: 320, height: 180, fps: 10, timeoutMs: 60_000, singlePassMaxInputs: 3 }
  return { directory, workspace, ctx, options, editor: createVideoEditor(ctx, options) }
}

it('validates the configured single-pass input bound before acquiring media services', async ({ onTestFinished }) => {
  expect(Config({}).videoEditSinglePassMaxInputs).toBe(3)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  for (const limit of [0, 33, 1.5, Number.NaN]) {
    expect(() => Config({ videoEditSinglePassMaxInputs: limit })).toThrow()
    expect(() => createVideoEditor(ctx, {
      session: mediaSession(SessionId('invalid-edit-config')), workspaceRoot: '/unused-fixture',
      fps: 30, timeoutMs: 1000, singlePassMaxInputs: limit,
    })).toThrow(expect.objectContaining({ code: 'VIDEO_EDIT_INVALID_INPUT' }))
  }
})

it('refuses read-only workspaces before resolving or launching media executables', async ({ onTestFinished }) => {
  const { ctx, editor } = await fixture('read-only', onTestFinished)
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.preflight(new AbortController().signal)).rejects.toMatchObject({ code: 'VIDEO_EDIT_SANDBOX_DENIED' })
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects malformed preview sample times before any subprocess or output directory creation', async ({ onTestFinished }) => {
  const { workspace, ctx, editor } = await fixture('danger-full-access', onTestFinished)
  const source = join(workspace, 'source.mp4'), output = join(workspace, 'samples')
  await writeFile(source, 'unchanged source')
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  for (const times of [[], [-1], [Number.NaN], [Number.POSITIVE_INFINITY], [1, 1], [2, 1],
    Array.from({ length: 13 }, (_value, index) => index)]) {
    await expect(editor.preview!(source, output, new AbortController().signal, times))
      .rejects.toMatchObject({ code: 'VIDEO_EDIT_INVALID_INPUT' })
  }
  expect(spawn).not.toHaveBeenCalled()
  expect(existsSync(output)).toBe(false)
  expect(await readFile(source, 'utf8')).toBe('unchanged source')
})

it('requires the explicit bundled executable directory and never falls back to PATH', async ({ onTestFinished }) => {
  const { ctx, editor } = await fixture('danger-full-access', onTestFinished)
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.preflight(new AbortController().signal)).rejects.toMatchObject({ code: 'VIDEO_EDIT_RUNTIME_UNAVAILABLE' })
  expect(spawn).not.toHaveBeenCalled()
})

it('retains cancellation while resolving a bundled executable without reporting a missing runtime', async ({ onTestFinished }) => {
  const { ctx, editor } = await fixture('danger-full-access', onTestFinished)
  const cancellation = new AbortController()
  vi.spyOn(ctx.subprocess, 'resolveExecutable').mockImplementation(async () => {
    cancellation.abort(new Error('private fixture path and token'))
    throw cancellation.signal.reason
  })
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  const failure: unknown = await editor.preflight(cancellation.signal).catch((error: unknown) => error)
  expect(failure).toMatchObject({ code: 'VIDEO_EDIT_CANCELLED',
    diagnostic: { tool: 'ffmpeg', stage: 'runtime', interruption: 'cancelled' } })
  expect(videoProjectFailure(failure).message).not.toMatch(/private|token|未准备好|服务器/u)
  expect(spawn).not.toHaveBeenCalled()
})

it('distinguishes deadline diagnostics from an explicit user cancellation without exposing the private cause', () => {
  const failure = new VideoEditError('VIDEO_EDIT_CANCELLED', 'private path and token', {
    cause: new Error('private path and token'),
    diagnostic: { tool: 'ffmpeg', stage: 'assemble', exitCode: 0, signal: null, interruption: 'deadline' },
  })
  expect(videoProjectFailure(failure)).toEqual({ code: 'VIDEO_EDIT_CANCELLED',
    message: '本地视频处理超时已停止，原始片段保留。可重试剪辑，无需重新付费生成。 本地诊断：ffmpeg/assemble/exit=0/deadline。' })
})

it('fails closed when the session sandbox refuses a video subprocess', async ({ onTestFinished }) => {
  const { ctx, editor } = await fixture('workspace-write', onTestFinished)
  class DeniedSandbox extends SandboxProvider {
    override async confine(argv: readonly string[], policy: SandboxPolicy): Promise<ConfinedArgv> {
      expect(argv[1]).toBe('-version')
      expect(policy.mode).toBe('workspace-write')
      throw new Error('fixture sandbox unavailable')
    }
  }
  const sandbox = await ctx.plugin(DeniedSandbox)
  onTestFinished(async () => { await sandbox.dispose() })
  vi.spyOn(ctx.subprocess, 'resolveExecutable').mockResolvedValue('/fixture/ffmpeg')
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.preflight(new AbortController().signal)).rejects.toMatchObject({ code: 'VIDEO_EDIT_SANDBOX_DENIED' })
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects input outside the workspace and authorized project directories before probing', async ({ onTestFinished }) => {
  const { directory, ctx, editor } = await fixture('danger-full-access', onTestFinished)
  const outside = join(directory, 'private.mp4')
  await writeFile(outside, 'private-video')
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.probe(outside, new AbortController().signal)).rejects.toMatchObject({ code: 'VIDEO_EDIT_INVALID_INPUT' })
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects linked generated clips even when their target is in the authorized project', async ({ onTestFinished }) => {
  const { directory, ctx, options } = await fixture('danger-full-access', onTestFinished)
  const owned = join(directory, 'project-clips')
  await mkdir(owned)
  await writeFile(join(owned, 'original.mp4'), 'private-video')
  await symlink(join(owned, 'original.mp4'), join(owned, 'alias.mp4'))
  const editor = createVideoEditor(ctx, { ...options, ownedMediaRoots: [owned] })
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.probe(join(owned, 'alias.mp4'), new AbortController().signal)).rejects.toMatchObject({ code: 'VIDEO_EDIT_INVALID_INPUT' })
  expect(spawn).not.toHaveBeenCalled()
})

it('rejects an output subtree symlink escaping the workspace before starting any process', async ({ onTestFinished }) => {
  const { directory, workspace, ctx, editor } = await fixture('danger-full-access', onTestFinished)
  const outside = join(directory, 'outside')
  await mkdir(outside)
  const linked = join(workspace, 'linked-output')
  await symlink(outside, linked)
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.preflight(new AbortController().signal, join(linked, 'project')))
    .rejects.toMatchObject({ code: 'VIDEO_EDIT_INVALID_INPUT' })
  expect(spawn).not.toHaveBeenCalled()
  expect(await readdir(outside)).toEqual([])
})

const binaryRoot = process.env.DSH_VIDEO_TEST_RUNTIME_ROOT
const native = binaryRoot !== undefined && existsSync(join(binaryRoot, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'))

it.skipIf(!native || process.platform !== 'win32')('edits a real clip through the Windows workspace-write sandbox without changing its session permission', async ({ onTestFinished }) => {
  const { workspace, ctx, editor } = await fixture('workspace-write', onTestFinished, binaryRoot)
  const sandbox = await ctx.plugin(LocalSandbox)
  onTestFinished(async () => { await sandbox.dispose() })
  const confine = vi.spyOn(ctx.sandbox, 'confine')
  const binary = join(binaryRoot!, 'bin', 'ffmpeg.exe')
  const source = join(workspace, '工作区 原片.mp4')
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=10:d=0.8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source], { timeout: 30_000 })
  const original = await readFile(source)
  const output = join(workspace, '成片', 'final.mp4')
  const result = await editor.compose({ clips: [{ path: source }], outputPath: output,
    totalDurationSeconds: 0.5, signal: new AbortController().signal })
  expect(result.durationSeconds).toBeCloseTo(0.5, 1)
  expect(confine.mock.calls.length).toBeGreaterThan(3)
  expect(confine.mock.calls.every(([_argv, policy]) => policy.mode === 'workspace-write')).toBe(true)
  expect((await readFile(source)).equals(original)).toBe(true)
})

it.skipIf(!native)('keeps single-clip editing local with Chinese names and spaces', async ({ onTestFinished }) => {
  const { workspace, editor } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const source = join(workspace, '第一段 参考视频.mp4')
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=24:d=0.8',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source], { timeout: 30_000 })
  const original = await readFile(source)
  const output = join(workspace, '成片 文件夹', '最终 视频.mp4')
  const result = await editor.compose({ clips: [{ path: source, startSeconds: 0.1, endSeconds: 0.6 }],
    outputPath: output, signal: new AbortController().signal })
  expect(result.durationSeconds).toBeCloseTo(0.5, 1)
  expect((await readFile(source)).equals(original)).toBe(true)
  expect(await readdir(join(workspace, '成片 文件夹'))).toEqual(['最终 视频.mp4'])
})

it.skipIf(!native)('reports the local encoding stage and exit code for clips whose metadata survives damaged video bytes', async ({ onTestFinished }) => {
  const { workspace, ctx, editor } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const source = join(workspace, '私人 片段.mp4')
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=10:d=1',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source], { timeout: 30_000 })
  const damaged = await readFile(source)
  const mediaTag = damaged.indexOf(Buffer.from('mdat'))
  expect(mediaTag).toBeGreaterThan(3)
  const atomLength = damaged.readUInt32BE(mediaTag - 4)
  // The MP4 index still probes successfully; only the encoded frame payload is damaged.
  damaged.fill(0, mediaTag + 4, mediaTag - 4 + atomLength)
  await writeFile(source, damaged)
  await expect(editor.probe(source, new AbortController().signal)).resolves.toMatchObject({ durationSeconds: 1 })
  let encoding: SubprocessHandle | undefined
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const child = originalSpawn(spec)
    if (spec.argv.includes('-filter_complex')) encoding = child
    return child
  })
  const output = join(workspace, 'artifacts', 'final.mp4')
  const failure: unknown = await editor.compose({ clips: [{ path: source }], outputPath: output,
    signal: new AbortController().signal }).catch((error: unknown) => error)
  expect(encoding).toBeDefined()
  const outcome = await encoding!.done
  expect(outcome.signal).toBeNull()
  expect(outcome.exitCode).toBeGreaterThan(0)
  expect(failure).toMatchObject({ code: 'VIDEO_EDIT_FAILED',
    diagnostic: { tool: 'ffmpeg', stage: 'assemble', ...outcome } })
  const report = videoProjectFailure(failure)
  expect(report.message).toContain(`本地诊断：ffmpeg/assemble/exit=${String(outcome.exitCode)}。`)
  expect(report.message).toContain('无需重新付费生成')
  expect(report.message).not.toMatch(/服务器|Invalid NAL|私人|\.mp4|\/Users|workspace/u)
  expect((await readFile(source)).equals(damaged)).toBe(true)
  expect(existsSync(output)).toBe(false)
  expect(await readdir(join(workspace, 'artifacts'))).toEqual([])
})

it.skipIf(!native)('checks the exact export tree through session filesystem policy before encoding', async ({ onTestFinished }) => {
  const { workspace, ctx, editor } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const outputDirectory = join(workspace, 'artifacts', 'restricted-project')
  const write = vi.spyOn(ctx.fs, 'writeText').mockRejectedValueOnce(new Error('fixture target is not writable'))
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  await expect(editor.preflight(new AbortController().signal, outputDirectory))
    .rejects.toMatchObject({ code: 'VIDEO_EDIT_RUNTIME_UNAVAILABLE' })
  const target = write.mock.calls[0]?.[0]
  expect(target).toBeDefined()
  if (target === undefined) throw new Error('missing output permission check')
  expect(ctx.fs.processPath(target)).toContain(outputDirectory)
  expect(write.mock.calls[0]?.[4]?.mode).toBe('danger-full-access')
  expect(spawn.mock.calls.every(([spec]) => spec.argv[1] === '-version')).toBe(true)
  expect(existsSync(outputDirectory)).toBe(false)
})

it.skipIf(!native)('normalizes real clips with and without audio, trims and publishes a verified MP4 without changing sources', async ({ onTestFinished }) => {
  const { workspace, editor } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const first = join(workspace, 'first.mp4'), second = join(workspace, 'second.mp4')
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=10:d=1.2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1.2',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', first], { timeout: 30_000 })
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=24:d=1.6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', second], { timeout: 30_000 })
  const originalFirst = await readFile(first), originalSecond = await readFile(second)
  const output = join(workspace, 'artifacts', 'final.mp4')
  const result = await editor.compose({ clips: [{ path: first, startSeconds: 0.2, endSeconds: 1.1 },
    { path: second, startSeconds: 0.1, endSeconds: 1.1 }],
  outputPath: output, totalDurationSeconds: 1.5, signal: new AbortController().signal })
  expect(result.durationSeconds).toBeCloseTo(1.5, 1)
  expect(await editor.probe(output, new AbortController().signal)).toMatchObject({ durationSeconds: result.durationSeconds })
  expect((await readFile(first)).equals(originalFirst)).toBe(true)
  expect((await readFile(second)).equals(originalSecond)).toBe(true)
  expect(await readdir(join(workspace, 'artifacts'))).toEqual(['final.mp4'])
  await expect(editor.compose({ clips: [{ path: first }], outputPath: output, signal: new AbortController().signal }))
    .rejects.toMatchObject({ code: 'VIDEO_EDIT_INVALID_INPUT' })
}, 60_000)

it.skipIf(!native)('encodes 45 seconds once while preserving 24-to-30fps cuts and audio', async ({ onTestFinished }) => {
  const { workspace, ctx, options } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const editor = createVideoEditor(ctx, { ...options, fps: 30 })
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const clips = [
    { color: 'red', frequency: 440 }, { color: 'green', frequency: 660 }, { color: 'blue', frequency: 880 },
  ].map((value, index) => ({ ...value, path: join(workspace, `source-${String(index)}.mp4`) }))
  for (const clip of clips) {
    execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=${clip.color}:s=160x120:r=24:d=15.083333`,
      '-f', 'lavfi', '-i', `sine=frequency=${String(clip.frequency)}:sample_rate=32000:duration=15.083333`,
      '-vf', 'noise=alls=10:allf=t+u:all_seed=17',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', clip.path], { timeout: 30_000 })
  }
  let editingEncodes = 0
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (spec.argv.includes('-filter_complex') && spec.argv.includes('libx264')) editingEncodes += 1
    return originalSpawn(spec)
  })
  const output = join(workspace, 'artifacts', 'forty-five.mp4')
  const result = await editor.compose({ clips: clips.map(clip => ({ path: clip.path })), outputPath: output,
    totalDurationSeconds: 45, signal: new AbortController().signal })
  expect(result.durationSeconds).toBeCloseTo(45, 1)
  expect(editingEncodes).toBe(1)
  const probe = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe')
  const metadata: unknown = JSON.parse(execFileSync(probe, ['-v', 'error', '-count_frames', '-show_entries',
    'stream=codec_type,width,height,avg_frame_rate,nb_read_frames,sample_rate,channels', '-of', 'json', output], { encoding: 'utf8' }))
  expect(metadata).toMatchObject({ streams: [
    { codec_type: 'video', width: 320, height: 180, avg_frame_rate: '30/1', nb_read_frames: '1350' },
    { codec_type: 'audio', sample_rate: '48000', channels: 2 },
  ] })
  for (const [time, channel] of [[14.9, 0], [15.2, 1], [29.9, 1], [30.3, 2], [44.9, 2]]) {
    const pixel = execFileSync(binary, ['-v', 'error', '-ss', String(time), '-i', output,
      '-frames:v', '1', '-vf', 'format=rgb24,crop=1:1:iw/2:ih/2', '-f', 'rawvideo', 'pipe:1'])
    expect(pixel[channel!]).toBeGreaterThan(90)
    expect(pixel[channel!]).toBeGreaterThan(Math.max(...[...pixel].filter((_value, index) => index !== channel)) * 2)
  }
  for (const [time, frequency] of [[14.8, 440], [15.15, 660], [29.8, 660], [30.25, 880], [44.8, 880]]) {
    const pcm = execFileSync(binary, ['-v', 'error', '-ss', String(time), '-i', output,
      '-t', '0.1', '-map', '0:a:0', '-ac', '1', '-ar', '48000', '-f', 'f32le', 'pipe:1'])
    const samples = Array.from({ length: pcm.length / 4 }, (_, index) => pcm.readFloatLE(index * 4))
    const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length)
    const crossings = samples.filter((value, index) => index > 0 && value >= 0 && samples[index - 1]! < 0).length
    expect(rms).toBeGreaterThan(0.02)
    expect(Math.abs(crossings * 10 - frequency!)).toBeLessThanOrEqual(20)
  }
  expect(await readdir(join(workspace, 'artifacts'))).toEqual(['forty-five.mp4'])
}, 60_000)

it.skipIf(!native)('keeps serial normalization when four clips exceed the configured decoder bound', async ({ onTestFinished }) => {
  const { workspace, ctx, editor } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const source = join(workspace, 'source.mp4')
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=10:d=0.4',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=0.4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-shortest', source], { timeout: 30_000 })
  let editingEncodes = 0
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    if (spec.argv.includes('-filter_complex') && spec.argv.includes('libx264')) editingEncodes += 1
    return originalSpawn(spec)
  })
  const output = join(workspace, 'artifacts', 'four-clips.mp4')
  const result = await editor.compose({ clips: Array.from({ length: 4 }, () => ({ path: source, endSeconds: 0.3 })),
    outputPath: output, totalDurationSeconds: 1.2, signal: new AbortController().signal })
  expect(result.durationSeconds).toBeCloseTo(1.2, 1)
  expect(editingEncodes).toBe(5)
  expect(await readdir(join(workspace, 'artifacts'))).toEqual(['four-clips.mp4'])
}, 60_000)

it.skipIf(!native)('cancels a real encoding and waits for its process range before deleting temporary files', async ({ onTestFinished }) => {
  const { workspace, ctx, editor } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const first = join(workspace, 'source.mp4'), output = join(workspace, 'artifacts', 'cancelled.mp4')
  execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=160x120:r=10:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', first], { timeout: 30_000 })
  const abort = new AbortController()
  const originalSpawn = ctx.subprocess.spawn.bind(ctx.subprocess)
  let encoding: SubprocessHandle | undefined
  vi.spyOn(ctx.subprocess, 'spawn').mockImplementation((spec) => {
    const child = originalSpawn(spec)
    if (spec.argv.includes('-filter_complex')) {
      encoding = child
      setTimeout(() => { abort.abort(new Error('fixture cancellation')) }, 5)
    }
    return child
  })
  await expect(editor.compose({ clips: [{ path: first }], outputPath: output, signal: abort.signal }))
    .rejects.toMatchObject({ code: 'VIDEO_EDIT_CANCELLED' })
  expect(encoding).toBeDefined()
  expect(await encoding!.waitForExit()).toBe(true)
  expect(existsSync(output)).toBe(false)
  expect(await readdir(join(workspace, 'artifacts'))).toEqual([])
  expect(existsSync(first)).toBe(true)
}, 60_000)

it.skipIf(!native)('keeps the first generated clip’s portrait canvas and reads only its authorized private directory', async ({ onTestFinished }) => {
  const { directory, workspace, ctx, options } = await fixture('danger-full-access', onTestFinished, binaryRoot)
  const owned = join(directory, 'owned-project-clips')
  await mkdir(owned)
  const binary = join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  const first = join(owned, 'portrait.mp4'), second = join(workspace, 'landscape.mp4')
  for (const [path, size] of [[first, '160x240'], [second, '320x180']]) {
    execFileSync(binary, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=blue:s=${size!}:r=10:d=0.7`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path!], { timeout: 30_000 })
  }
  const { width: _width, height: _height, ...sourceCanvasOptions } = options
  const editor = createVideoEditor(ctx, { ...sourceCanvasOptions, ownedMediaRoots: [owned] })
  const output = join(workspace, 'portrait-output.mp4')
  await editor.compose({ clips: [{ path: first }, { path: second }], outputPath: output,
    totalDurationSeconds: 1, signal: new AbortController().signal })
  const metadata = execFileSync(join(binaryRoot!, 'bin', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'),
    ['-v', 'error', '-show_entries', 'stream=codec_type,width,height', '-of', 'json', output], { encoding: 'utf8' })
  expect(JSON.parse(metadata)).toMatchObject({ streams: [{ codec_type: 'video', width: 160, height: 240 }, { codec_type: 'audio' }] })
}, 60_000)
