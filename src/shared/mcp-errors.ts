/** Stable, credential-free messages for the desktop surface. */
export function mcpErrorText(code: string, english = false): string {
  const messages: Record<string, [string, string]> = {
    'mcp-config-changed': [
      '配置已变化，请刷新后重新选择工具。',
      'Configuration changed. Refresh and select the tools again.',
    ],
    'mcp-connect-failed': [
      '连接失败，请检查公共 HTTPS 地址、凭据和服务状态。',
      'Connection failed. Check the public HTTPS endpoint, credentials and server status.',
    ],
    'mcp-disconnected': [
      '连接已断开，请测试连接后重试。',
      'Disconnected. Test the connection before trying again.',
    ],
    'mcp-public-network-required': [
      '当前只支持公共网络服务，不能连接本机或内网地址。',
      'Only public services are supported. Local and private addresses are unavailable.',
    ],
    'mcp-invalid-url': [
      '请输入不含用户名、密码、查询参数或片段的 HTTPS 地址。',
      'Enter an HTTPS URL without credentials, query parameters or fragments.',
    ],
    'mcp-transport-unsupported': [
      '导入配置包含尚不支持的传输方式。',
      'The imported configuration contains an unsupported transport.',
    ],
    'mcp-vault-unavailable': [
      '系统凭据加密不可用，凭据未保存。',
      'System credential encryption is unavailable. Credentials were not saved.',
    ],
    'mcp-write-blocked': [
      '有未确认的调用，请先在待核对调用中处理。',
      'A call is unresolved. Review it before making further changes.',
    ],
    'mcp-result-unknown': [
      '远程结果未知，请核实服务端实际结果后再继续写入。',
      'The remote result is unknown. Verify the outcome before further writes.',
    ],
    'mcp-review-cancelled': ['已取消核对。', 'Review cancelled.'],
    'mcp-resolution-stale': [
      '调用状态已变化，请刷新后核对。',
      'The call state changed. Refresh before reviewing it.',
    ],
    'mcp-too-many-tools': [
      '工具数量超过限制，请减少选择或缩小服务目录。',
      'Too many tools. Reduce the selection or server catalog.',
    ],
    'mcp-invalid-input': [
      '参数格式不符合工具要求。',
      'The input does not match the tool requirements.',
    ],
  };
  return (
    messages[code]?.[english ? 1 : 0] ??
    (english
      ? 'The operation could not be completed. Check the configuration and try again.'
      : '操作未完成，请检查配置后重试。')
  );
}
