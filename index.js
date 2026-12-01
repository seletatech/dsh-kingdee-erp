import { defineTool } from '@deepseek-ai/dsh-tools'
import { createClient } from './webapi.js'

export const name = 'dsh-kingdee-erp'
export const inject = ['tools']

const reads = ['ExecuteBillQuery', 'View', 'GetSysReportData']
const writes = ['Draft', 'Save', 'BatchSave', 'Submit', 'Audit', 'UnAudit', 'Delete', 'Push', 'Allocate', 'GroupSave', 'FlexSave', 'ExecuteOperation']
const scopedId = /^[A-Za-z0-9_]+$/

export function apply(ctx) {
  if (!process.env.KINGDEE_URL) return
  const call = createClient(process.env)
  const grants = (process.env.KINGDEE_GRANTS ?? '').split(',').map(grant => grant.trim()).filter(Boolean)
  const enabled = [...reads, ...writes].filter(operation => grants.some(grant => grant.startsWith(operation + ':')))
  if (!enabled.length) return
  const toolName = 'kingdee_webapi'

  function validate({ operation, form_id, operation_code, data_json, bom_version }) {
    const custom = operation === 'ExecuteOperation'
    if (custom ? typeof operation_code !== 'string' || !scopedId.test(operation_code) : operation_code !== undefined) {
      throw new Error('An operation code is required only for ExecuteOperation.')
    }
    const grant = custom ? `${operation}:${form_id}:${operation_code}` : `${operation}:${form_id}`
    if (!enabled.includes(operation) || typeof form_id !== 'string' || !scopedId.test(form_id)
        || !grants.includes(grant)) {
      throw new Error('Operation and form are not enabled for this profile.')
    }
    if (typeof data_json !== 'string' || Buffer.byteLength(data_json) > 32768) {
      throw new Error('Provide a JSON object up to 32 KiB.')
    }
    const data = JSON.parse(data_json)
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Expected a JSON object.')
    if (Object.keys(data).some(key => key.toLowerCase() === 'formid')) {
      throw new Error('Pass the form ID separately.')
    }
    if (operation === 'ExecuteBillQuery' || operation === 'GetSysReportData') {
      if (!Number.isInteger(data.Limit) || data.Limit < 1 || data.Limit > 200
          || (data.TopRowCount !== undefined && data.TopRowCount !== 0)) {
        throw new Error('Limit must be an integer between 1 and 200. Use StartRow to paginate.')
      }
    }
    if (bom_version !== undefined) {
      if (operation !== 'ExecuteBillQuery' || form_id !== 'ENG_BOM' ||
          typeof bom_version !== 'string' || !/^[A-Za-z0-9_.-]{1,160}$/.test(bom_version) ||
          Object.keys(data).some(key => !['Limit', 'StartRow'].includes(key))) {
        throw Error('Use bom_version only for ENG_BOM with Limit and optional StartRow.')
      }
      data.FilterString = `FNumber = '${bom_version}'`
      data.FieldKeys = 'FID,FNumber,FUseOrgId.FNumber,FDocumentStatus,FForbidStatus,FTreeEntity_FEntryId,FMaterialIDChild.FNumber,FChildUnitID.FNumber,FNumerator,FDenominator'
      data.OrderString = 'FID ASC,FTreeEntity_FEntryId ASC'
    }
    return operation === 'ExecuteBillQuery'
      ? [JSON.stringify({ ...data, FormId: form_id })]
      : [form_id, ...(custom ? [operation_code] : []), JSON.stringify(data)]
  }

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (exec.name !== toolName) return next()
    try {
      const args = exec.arguments
      const parameters = validate(args)
      if (writes.includes(args.operation)) {
        return { kind: 'ask', reason: `Kingdee ${args.operation} ${args.form_id}${args.operation_code ? ` (${args.operation_code})` : ''}: ${parameters.at(-1)}` }
      }
      return next()
    } catch {
      return { kind: 'deny', reason: 'Kingdee request is outside the profile grants or has invalid parameters.' }
    }
  })

  ctx.tools.register(defineTool({
    name: toolName,
    description: `Call a Kingdee K3Cloud WebAPI operation. Allowed operation/form pairs: ${grants.join(', ')}. For writes, show the intended changes and wait for native approval. If a write fails or times out, verify the ERP state before retrying.`,
    parameters: {
      operation: { type: 'string', enum: enabled, required: true },
      form_id: { type: 'string', required: true },
      operation_code: { type: 'string', description: 'Native operation code for ExecuteOperation only.' },
      bom_version: { type: 'string', description: '查 BOM 子项和用量时，使用 ExecuteBillQuery、ENG_BOM 和完整 BOM 版本号。data_json 只传 Limit 和可选 StartRow。按组织区分结果，确认适用组织后计算用量。查询失败时核对字段和筛选条件后再判断权限。' },
      data_json: { type: 'string', required: true, description: 'JSON object using Kingdee field names. Pass FormId separately. Queries and reports require Limit (1–200).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', required: true },
          response_json: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    timeoutMs: 40000,
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const { ok, response } = await call(args.operation, validate(args), exec.signal)
      return { ok, response_json: JSON.stringify(response) }
    },
  }))
}
