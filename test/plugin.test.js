import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import SystemPrompt from '@deepseek-ai/dsh-system-prompt'
import ToolRuntime from '@deepseek-ai/dsh-tools'
import * as Executor from '@deepseek-ai/dsh-tool-executor-native'
import * as Plugin from '../index.js'

test('native DSH queries and approves only explicitly enabled ERP operations', async t => {
  const traffic = []
  const server = createServer(async (req, res) => {
    const buffers = []
    for await (const part of req) buffers.push(part)
    const body = JSON.parse(Buffer.concat(buffers))
    const operation = req.url.split('.').at(-3)
    traffic.push({ operation, body, cookie: req.headers.cookie })
    if (operation === 'LoginByAppSecret') {
      res.setHeader('set-cookie', ['sid=fixture; HttpOnly', 'route=test; Path=/'])
      res.end(JSON.stringify({ LoginResultType: 1 }))
    } else {
      const result = operation === 'ExecuteBillQuery'
        ? [[101, 'SO-FIXTURE']]
        : { Result: { ResponseStatus: { IsSuccess: operation !== 'Audit' } } }
      res.end(JSON.stringify(result))
    }
  }).listen(0, '127.0.0.1')
  t.after(() => server.close())
  await once(server, 'listening')
  for (const [key, value] of Object.entries({
    KINGDEE_URL: `http://127.0.0.1:${server.address().port}/K3Cloud`,
    KINGDEE_ACCOUNT: 'fixture', KINGDEE_USER: 'fixture', KINGDEE_APP_ID: 'fixture',
    KINGDEE_APP_SECRET: 'fixture-only',
    KINGDEE_GRANTS: 'ExecuteBillQuery:SAL_SaleOrder,ExecuteBillQuery:ENG_BOM,Save:SAL_SaleOrder,Audit:SAL_SaleOrder,ExecuteOperation:SAL_SaleOrder:Close',
  })) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (previous === undefined) delete process.env[key]
      else process.env[key] = previous
    })
  }

  const ctx = new Context()
  await ctx.plugin(SystemPrompt)
  await ctx.plugin(ToolRuntime)
  await ctx.plugin(Executor)
  const fiber = await ctx.plugin(Plugin)
  t.after(() => fiber.dispose())
  const agent = { session: { header: { cwd: process.cwd() } } }
  async function run(operation, data, form = 'SAL_SaleOrder', operation_code, bom_version) {
    const result = await ctx.tools.execute({
      calls: [{ type: 'tool-call', id: 'fixture', name: 'kingdee_webapi',
        arguments: JSON.stringify({ operation, form_id: form, operation_code, bom_version, data_json: JSON.stringify(data) }) }],
      agent,
      signal: new AbortController().signal,
    })
    return result.results[0].result
  }

  assert.deepEqual(ctx.tools.schemas().map(tool => tool.name), ['kingdee_webapi'])
  assert.equal((await run('ExecuteBillQuery', { Limit: 201 })).isError, true)
  assert.equal((await run('ExecuteBillQuery', { Limit: 10 }, 'OTHER')).isError, true)
  assert.equal((await run('Save', { Model: { FName: 'fixture' } })).isError, true)
  assert.equal(traffic.length, 0)

  const query = await run('ExecuteBillQuery', { Limit: 10, FieldKeys: 'FID,FBillNo' })
  assert.equal(query.isError, false)
  assert.match(JSON.stringify(query), /SO-FIXTURE/)
  assert.equal(traffic[0].body.appSecret, 'fixture-only')
  assert.deepEqual(JSON.parse(JSON.parse(traffic[1].body.parameters)[0]), {
    FormId: 'SAL_SaleOrder', Limit: 10, FieldKeys: 'FID,FBillNo',
  })
  assert.equal(traffic[1].cookie, 'sid=fixture; route=test')

  let decision = 'rejected'
  const approvals = []
  ctx.provide('approval', { request: async request => {
    approvals.push(request)
    return decision
  } })
  const save = { Model: { FName: 'fixture' } }
  assert.equal((await run('Save', save)).isError, true)
  assert.equal(traffic.length, 2)
  decision = 'allowed-once'
  assert.equal((await run('Save', save)).isError, false)
  assert.deepEqual(JSON.parse(traffic[2].body.parameters), ['SAL_SaleOrder', JSON.stringify(save)])
  assert.match(JSON.stringify(approvals), /FName/)
  const audit = await run('Audit', { Numbers: ['SO-FIXTURE'] })
  assert.match(JSON.stringify(audit), /"ok"\s*:\s*false|\\"ok\\"\s*:\s*false/)
  const close = { Numbers: ['SO-FIXTURE'] }
  assert.equal((await run('ExecuteOperation', close, 'SAL_SaleOrder', 'Other')).isError, true)
  assert.equal((await run('ExecuteOperation', close, 'SAL_SaleOrder', 'Close')).isError, false)
  assert.deepEqual(JSON.parse(traffic[4].body.parameters), ['SAL_SaleOrder', 'Close', JSON.stringify(close)])
  assert.deepEqual(traffic.map(x => x.operation), ['LoginByAppSecret', 'ExecuteBillQuery', 'Save', 'Audit', 'ExecuteOperation'])
  const bom = await run('ExecuteBillQuery', { Limit: 20 }, 'ENG_BOM', undefined, 'MAT-1260_A')
  assert.equal(bom.isError, false)
  const sent = JSON.parse(JSON.parse(traffic.at(-1).body.parameters)[0])
  assert.equal(sent.FilterString, "FNumber = 'MAT-1260_A'")
  assert.match(sent.FieldKeys, /FMaterialIDChild.FNumber/)
  assert.doesNotMatch(sent.FieldKeys, /FBillNo|FDate/)
  assert.equal((await run('ExecuteBillQuery', { Limit: 20 }, 'ENG_BOM', undefined, "A' OR '1")).isError, true)

})
