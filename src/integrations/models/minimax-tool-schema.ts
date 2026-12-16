type FetchLike = typeof fetch;

interface JsonObject {
  [key: string]: unknown;
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * MiniMax 的 Responses / Chat / Anthropic 三个入口都要求工具参数是对象。
 * 顶层是 `oneOf` / `anyOf` 联合、又没有 `type` 的 schema 会被判为参数错误
 * （HTTP 400，错误码 2013），而这类 schema 正是 zod 判别联合的正常输出。
 * 这里只补一个 `type: "object"`，联合分支原样保留，不改字段与约束。
 */
function withObjectType(parameters: unknown): unknown {
  if (!isJsonObject(parameters)) return parameters;
  if (parameters.type !== undefined) return parameters;
  if (parameters.oneOf === undefined && parameters.anyOf === undefined) return parameters;
  return { ...parameters, type: 'object' };
}

function patchTool(tool: unknown): unknown {
  if (!isJsonObject(tool)) return tool;
  // Chat Completions：{ type: "function", function: { parameters } }
  if (isJsonObject(tool.function) && 'parameters' in tool.function) {
    const parameters = withObjectType(tool.function.parameters);
    if (parameters === tool.function.parameters) return tool;
    return { ...tool, function: { ...tool.function, parameters } };
  }
  // Responses：{ type: "function", parameters }
  if ('parameters' in tool) {
    const parameters = withObjectType(tool.parameters);
    return parameters === tool.parameters ? tool : { ...tool, parameters };
  }
  // Anthropic Messages：{ name, input_schema }
  if ('input_schema' in tool) {
    const inputSchema = withObjectType(tool.input_schema);
    return inputSchema === tool.input_schema ? tool : { ...tool, input_schema: inputSchema };
  }
  return tool;
}

/** 只在确有工具参数需要修正时重写请求体，其余请求原样交给 SDK。 */
export function withMinimaxToolSchemas(baseFetch: FetchLike): FetchLike {
  return async (input, init) => {
    const body = init?.body;
    if (typeof body === 'string' && body.includes('"tools"')) {
      try {
        const parsed: unknown = JSON.parse(body);
        if (isJsonObject(parsed) && Array.isArray(parsed.tools)) {
          let changed = false;
          const tools = parsed.tools.map((tool) => {
            const patched = patchTool(tool);
            if (patched !== tool) changed = true;
            return patched;
          });
          if (changed)
            return baseFetch(input, { ...init, body: JSON.stringify({ ...parsed, tools }) });
        }
      } catch {
        // 请求体不是 JSON 时保持原样，解析失败不影响正常调用。
      }
    }
    return baseFetch(input, init);
  };
}
