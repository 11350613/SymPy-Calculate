import test, { after, before } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../index.js'

const pythonAvailable = spawnSync('python3', ['--version']).status === 0
const pythonTest = pythonAvailable || process.env.CI !== undefined ? test : test.skip
const processGroupTest = process.platform === 'win32' ? test.skip : pythonTest
const root = mkdtempSync(join(tmpdir(), 'sympy-calc-test-'))
const originalRoot = process.env.SYMPY_ROOT
const originalPython = process.env.SYMPY_PYTHON

function registerTool() {
  let tool
  apply({ tools: { register(value) { tool = value } } })
  return tool
}

function pythonExec() {
  return { signal: new AbortController().signal }
}

function restoreEnv() {
  if (originalRoot === undefined) delete process.env.SYMPY_ROOT
  else process.env.SYMPY_ROOT = originalRoot
  if (originalPython === undefined) delete process.env.SYMPY_PYTHON
  else process.env.SYMPY_PYTHON = originalPython
}

before(() => {
  process.env.SYMPY_ROOT = root
  process.env.SYMPY_PYTHON = 'python3'
})

after(() => {
  restoreEnv()
  rmSync(root, { recursive: true, force: true })
})

pythonTest('runs a valid Python script and trims output', async () => {
  const tool = registerTool()
  assert.equal(await tool.execute({ code: 'print("hello")' }, pythonExec()), 'hello')
})

pythonTest('returns a placeholder for silent scripts', async () => {
  const tool = registerTool()
  assert.equal(await tool.execute({ code: 'pass' }, pythonExec()), '(no output)')
})

pythonTest('reports successful stderr output', async () => {
  const tool = registerTool()
  const output = await tool.execute({
    code: 'import sys\nprint("out")\nprint("err", file=sys.stderr)',
  }, pythonExec())
  assert.equal(output, 'out\n[stderr]\nerr')
})

pythonTest('reports non-zero exit codes and stderr', async () => {
  const tool = registerTool()
  await assert.rejects(
    tool.execute({ code: 'raise ValueError("boom")' }, pythonExec()),
    (error) => error.message.includes('sympy_calculate: exit code 1')
      && error.message.includes('ValueError: boom'),
  )
})

pythonTest('does not persist Python state between calls', async () => {
  const tool = registerTool()
  assert.equal(await tool.execute({ code: 'x = 41' }, pythonExec()), '(no output)')
  await assert.rejects(tool.execute({ code: 'print(x)' }, pythonExec()), /NameError/)
})

pythonTest('uses the configured checkout and inherits the environment', async () => {
  const tool = registerTool()
  const marker = 'SYMPY_CALC_TEST_MARKER'
  const previous = process.env[marker]
  process.env[marker] = 'present'
  try {
    const output = await tool.execute({
      code: `import os\nprint(os.getcwd())\nprint(os.environ['PYTHONPATH'])\nprint(os.environ.get('${marker}'))`,
    }, pythonExec())
    assert.equal(output, `${root}\n${root}\npresent`)
  } finally {
    if (previous === undefined) delete process.env[marker]
    else process.env[marker] = previous
  }
})

pythonTest('preserves unicode output', async () => {
  const tool = registerTool()
  assert.equal(await tool.execute({ code: "print('αβγ你好')" }, pythonExec()), 'αβγ你好')
})

pythonTest('accepts exactly 2000 stdout characters', async () => {
  const tool = registerTool()
  const output = await tool.execute({
    code: "import sys\nsys.stdout.write('x' * 2000)",
  }, pythonExec())
  assert.equal(output, 'x'.repeat(2000))
})

pythonTest('truncates stdout at 2000 characters', async () => {
  const tool = registerTool()
  const output = await tool.execute({
    code: "import sys\nsys.stdout.write('x' * 2001)",
  }, pythonExec())
  assert.equal(output, 'x'.repeat(2000) + '\n[output truncated at 2000 characters]')
})

pythonTest('truncates stderr at 2000 characters', async () => {
  const tool = registerTool()
  const output = await tool.execute({
    code: "import sys\nsys.stderr.write('e' * 2001)",
  }, pythonExec())
  assert.equal(output, '[stderr]\n' + 'e'.repeat(2000) + '\n[output truncated at 2000 characters]')
})

pythonTest('adds one truncation marker when both streams overflow', async () => {
  const tool = registerTool()
  const output = await tool.execute({
    code: "import sys\nsys.stdout.write('x' * 2001)\nsys.stderr.write('e' * 2001)",
  }, pythonExec())
  assert.equal(
    output,
    'x'.repeat(2000)
      + '\n[stderr]\n'
      + 'e'.repeat(2000)
      + '\n[output truncated at 2000 characters]',
  )
})

pythonTest('does not let leading whitespace consume the output cap', async () => {
  const tool = registerTool()
  const output = await tool.execute({
    code: "import sys\nsys.stdout.write(' ' * 3000 + 'important')",
  }, pythonExec())
  assert.equal(output, 'important')
})

pythonTest('falls back cleanly when SYMPY_PYTHON is empty or blank', async () => {
  const tool = registerTool()
  const previous = process.env.SYMPY_PYTHON
  const expected = `sympy_calculate: no Python interpreter under ${root}. Set SYMPY_ROOT or SYMPY_PYTHON.`
  try {
    for (const value of ['', '   ']) {
      process.env.SYMPY_PYTHON = value
      await assert.rejects(
        tool.execute({ code: 'print(1)' }, pythonExec()),
        (error) => error.message === expected,
      )
    }
  } finally {
    process.env.SYMPY_PYTHON = previous
  }
})

pythonTest('cancels immediately when the signal is already aborted', async () => {
  const tool = registerTool()
  const controller = new AbortController()
  controller.abort()
  const started = Date.now()
  await assert.rejects(
    tool.execute({ code: 'import time\ntime.sleep(30)' }, { signal: controller.signal }),
    /cancelled/,
  )
  assert.ok(Date.now() - started < 5000)
})

processGroupTest('kills the whole Python process group on abort', async () => {
  const tool = registerTool()
  const pidFile = join(root, 'pids.txt')
  const controller = new AbortController()
  const promise = tool.execute({
    code: `import subprocess,time,os\np=subprocess.Popen(['sleep','60'])\nopen(${JSON.stringify(pidFile)},'w').write(f'{os.getpid()} {p.pid}')\ntime.sleep(60)`,
  }, { signal: controller.signal })
  try {
    const deadline = Date.now() + 10000
    while (!existsSync(pidFile) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
    assert.ok(existsSync(pidFile), 'child did not write pid file in time')
    const [childPid, grandchildPid] = readFileSync(pidFile, 'utf8').trim().split(' ').map(Number)
    controller.abort()
    await assert.rejects(promise, /cancelled/)
    for (const pid of [childPid, grandchildPid]) {
      let gone = false
      for (let attempt = 0; attempt < 100; attempt++) {
        try {
          process.kill(pid, 0)
        } catch {
          gone = true
          break
        }
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
      assert.ok(gone, `pid ${pid} still alive after abort`)
    }
  } finally {
    controller.abort()
    await promise.catch(() => {})
  }
})
