import {
  BrowserError,
  DEFAULT_BROWSER_SENSITIVE_ACTIONS,
  type BrowserSensitiveActions,
} from '../../shared/contracts/browser';

type Send = (method: string, params?: object) => Promise<Record<string, unknown>>;
const sensitivePatterns: Record<keyof BrowserSensitiveActions, string> = {
  passwords: 'password|密码',
  verificationCodes: 'one-time-code|验证码',
  payments: 'cc-|credit.?card|card.?number|cvv|cvc|支付',
};
export function isBrowserInputBlocked(identity: string, allowed: BrowserSensitiveActions) {
  return Object.entries(sensitivePatterns).some(
    ([category, pattern]) =>
      !allowed[category as keyof BrowserSensitiveActions] &&
      new RegExp(pattern, 'i').test(identity),
  );
}

/** 在隔离环境检查真实 DOM；页面覆写 focus/原型方法不能伪造校验结果。 */
const install = `function(allowedSensitiveActions, sensitivePatterns) {
  const target = this, document = target.ownerDocument, window = document.defaultView;
  let blocked = false;
  const problem = (focused) => {
    if (!target.isConnected || target.disabled) return 'browser-element-not-actionable';
    const identity = ['type', 'autocomplete', 'name', 'id', 'placeholder', 'aria-label']
      .map(name => target.getAttribute(name) || '').concat([...target.labels || []].map(label => label.textContent)).join(' ');
    if (Object.entries(sensitivePatterns).some(([category, pattern]) => !allowedSensitiveActions[category] && new RegExp(pattern, 'i').test(identity)))
      return 'browser-sensitive-input';
    if (focused && target.getRootNode().activeElement !== target) return 'browser-input-target-changed';
    return null;
  };
  const intercept = event => {
    if (problem(true) || event.composedPath()[0] !== target) {
      blocked = true;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  const events = ['keydown', 'keypress', 'beforeinput', 'textInput'];
  for (const event of events) window.addEventListener(event, intercept, true);
  return {
    prepare(editable, append) {
      let error = problem(false);
      if (error) return error;
      if (editable && (!['INPUT', 'TEXTAREA'].includes(target.tagName) || target.readOnly ||
          !['text', 'search', 'url', 'email', 'tel', 'textarea', 'password'].includes(target.type))) return 'browser-element-not-actionable';
      target.focus();
      error = problem(true);
      if (error) return error;
      if (editable) {
        // email 不支持 setSelectionRange，用受保护的 End 按键定位末尾。
        if (append && target.type === 'email') return 'email-end';
        if (append) target.setSelectionRange(target.value.length, target.value.length);
        else target.select();
      }
      return problem(true);
    },
    check() { return blocked ? 'browser-input-target-changed' : problem(true); },
    wasBlocked() { return blocked; },
    dispose() { for (const event of events) window.removeEventListener(event, intercept, true); }
  };
}`;

export async function createBrowserInputGuard(
  send: Send,
  backendNodeId: number,
  allowedSensitiveActions = DEFAULT_BROWSER_SENSITIVE_ACTIONS,
  frameId?: string,
) {
  const { frameTree } = (await send('Page.getFrameTree')) as {
    frameTree: { frame: { id: string } };
  };
  const { executionContextId } = await send('Page.createIsolatedWorld', {
    frameId: frameId || frameTree.frame.id,
    worldName: 'limea-browser-input',
  });
  const { object } = (await send('DOM.resolveNode', { backendNodeId, executionContextId })) as {
    object: { objectId: string };
  };
  let guardId: string | undefined;
  const release = (objectId: string) => send('Runtime.releaseObject', { objectId }).catch(() => {});
  try {
    const created = await send('Runtime.callFunctionOn', {
      objectId: object.objectId,
      functionDeclaration: install,
      arguments: [{ value: allowedSensitiveActions }, { value: sensitivePatterns }],
    });
    guardId = (created['result'] as { objectId?: string } | undefined)?.objectId;
    if (created['exceptionDetails'] || !guardId)
      throw new BrowserError('browser-input-guard-unavailable');
  } finally {
    await release(object.objectId);
  }
  const call = async (functionDeclaration: string, values: unknown[] = []) => {
    const response = await send('Runtime.callFunctionOn', {
      objectId: guardId,
      functionDeclaration,
      arguments: values.map((value) => ({ value })),
      returnByValue: true,
    });
    if (response['exceptionDetails']) throw new BrowserError('browser-element-not-actionable');
    return (response['result'] as { value?: unknown }).value;
  };
  return {
    async prepare(editable: boolean, append: boolean) {
      const result = await call('function(editable,append){return this.prepare(editable,append)}', [
        editable,
        append,
      ]);
      if (typeof result === 'string' && result !== 'email-end') throw new BrowserError(result);
      return result === 'email-end';
    },
    async check() {
      const result = await call('function(){return this.check()}');
      if (typeof result === 'string') throw new BrowserError(result);
    },
    async checkEvents() {
      if (await call('function(){return this.wasBlocked()}'))
        throw new BrowserError('browser-input-target-changed');
    },
    async dispose() {
      await call('function(){this.dispose()}').catch(() => {});
      await release(guardId!);
    },
  };
}
