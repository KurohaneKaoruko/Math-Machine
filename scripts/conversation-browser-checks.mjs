import assert from "node:assert/strict";

export async function checkSuggestionDrafts({ evaluate, capture, name = "configured" }) {
  const before = await evaluate("document.querySelector('#message-input').value");
  const result = await evaluate(`(() => {
    const input = document.querySelector('#message-input'), suggestion = document.querySelector('.suggestion');
    input.value = '我正在写的问题'; input.dispatchEvent(new Event('input')); suggestion.click();
    const result = { appendsWithoutReplacing: input.value === '我正在写的问题\\n\\n' + suggestion.dataset.prompt, staysEditable: document.activeElement === input, noSettingsPopup: !document.querySelector('#settings-dialog').open, noGeneration: document.querySelector('#stop-generation').hidden, draftSaved: sessionStorage.getItem('math-machine.draft.' + (sessionStorage.getItem('math-machine.chat-session') || 'new')) === input.value };
    input.value = '长'.repeat(7999); input.dispatchEvent(new Event('input')); suggestion.click();
    result.oversizeDoesNotReplaceDraft = input.value === '长'.repeat(7999) && !document.querySelector('#chat-error').hidden;
    input.value = ${JSON.stringify(before)}; input.dispatchEvent(new Event('input')); return result;
  })()`);
  for (const [name, passed] of Object.entries(result)) assert.equal(passed, true, name);
  await capture(`suggestion-${name}-confirm-before-send`);
  return result;
}

export async function checkApprovalBoundary({ evaluate, waitFor, capture }) {
  const result = {};
  const before = await evaluate("document.querySelector('#message-input').value");
  await evaluate(`(() => {
    const original = window.fetch; window.approvalSafety = { approvalRequests: 0, messageRequests: 0, cancellations: 0 };
    window.restoreApprovalSafety = () => { window.fetch = original; };
    window.fetch = async (input, options) => {
      const path = String(input);
      if (path.endsWith('/messages') && options?.method === 'POST') window.approvalSafety.messageRequests++;
      if (path.endsWith('/cancel') && options?.method === 'POST') window.approvalSafety.cancellations++;
      if (path.endsWith('/approve') && options?.method === 'POST') {
        const number = ++window.approvalSafety.approvalRequests;
        if (number === 2) await original(input, options);
        return new Promise(resolve => { window.releaseApprovalSafety = () => resolve(new Response(JSON.stringify({ error: { message: number === 1 ? '离线审批失败夹具' : '离线审批回执丢失夹具' } }), { status: 503, headers: { 'content-type': 'application/json' } })); });
      }
      return original(input, options);
    };
    window.approvalButton = [...document.querySelectorAll('#plan-summary button')].find(item => item.textContent === '批准计划并开始');
    window.approvalButton.click();
  })()`);
  await waitFor("typeof window.releaseApprovalSafety === 'function'", "approval request held before acknowledgement");
  const locked = await evaluate(`(() => {
    const current = sessionStorage.getItem('math-machine.chat-session');
    window.approvalButton.click(); document.querySelector('#new-chat').click(); document.querySelector('#chat-form').requestSubmit();
    [...document.querySelectorAll('#plan-summary button')].find(item => item.textContent === '取消计划').click();
    document.querySelector('#session-list .session-item').click(); document.querySelector('#active-model').dispatchEvent(new Event('change'));
    const input = document.querySelector('#message-input'); input.value += '（审批期间继续输入）'; input.dispatchEvent(new Event('input'));
    return { sameSession: sessionStorage.getItem('math-machine.chat-session') === current, navigationLocked: document.querySelector('#new-chat').disabled && document.querySelector('#active-model').disabled && [...document.querySelectorAll('#session-list button')].every(item => item.disabled), noConcurrentTurn: window.approvalSafety.messageRequests === 0 && document.querySelector('#send-message').disabled, singleApproval: window.approvalSafety.approvalRequests === 1, noConcurrentCancel: window.approvalSafety.cancellations === 0, draftEditable: !input.disabled && input.value.endsWith('（审批期间继续输入）'), visiblePending: !document.querySelector('#chat-flow-status').hidden && document.querySelector('#chat-flow-status').textContent.includes('审批'), planEditsLocked: [...document.querySelectorAll('#plan-summary [data-requires-idle], #plan-summary [data-requires-ready]')].every(item => item.disabled) };
  })()`);
  for (const [name, passed] of Object.entries(locked)) assert.equal(passed, true, name);
  Object.assign(result, locked);
  await capture("approval-waits-for-confirmation");
  await evaluate("window.releaseApprovalSafety(); delete window.releaseApprovalSafety");
  await waitFor("!document.querySelector('#new-chat').disabled && document.querySelector('#chat-error').textContent.includes('未自动启动') && !![...document.querySelectorAll('#plan-summary button')].find(item => item.textContent === '批准计划并开始')", "failed approval unlocks without starting a generation");
  result.failureDoesNotStart = await evaluate("window.approvalSafety.messageRequests === 0 && window.approvalSafety.approvalRequests === 1 && document.querySelector('#message-input').value.endsWith('（审批期间继续输入）')");
  assert.equal(result.failureDoesNotStart, true);

  await evaluate("[...document.querySelectorAll('#plan-summary button')].find(item => item.textContent === '批准计划并开始').click()");
  await waitFor("typeof window.releaseApprovalSafety === 'function' && window.approvalSafety.approvalRequests === 2", "server-side approval committed but acknowledgement held");
  assert.equal(await evaluate("document.querySelector('#new-chat').disabled"), true);
  await evaluate("window.releaseApprovalSafety()");
  await waitFor("!![...document.querySelectorAll('#plan-summary button')].find(item => item.textContent === '开始已批准计划') && !document.querySelector('#new-chat').disabled", "approved state is recoverable after a lost acknowledgement");
  result.lostAcknowledgementNeedsExplicitStart = await evaluate("window.approvalSafety.messageRequests === 0 && document.querySelector('#stop-generation').hidden && document.querySelector('#chat-error').textContent.includes('未自动启动')");
  assert.equal(result.lostAcknowledgementNeedsExplicitStart, true);
  await capture("approved-plan-explicit-start");
  await evaluate(`window.restoreApprovalSafety(); document.querySelector('#message-input').value = ${JSON.stringify(before)}; document.querySelector('#message-input').dispatchEvent(new Event('input'))`);
  return result;
}

export async function checkHistoryTransitions({ evaluate, waitFor, cdp, capture, firstSessionId, secondSessionId }) {
  const result = {}, before = await evaluate("document.querySelector('#message-input').value");
  const first = JSON.stringify(firstSessionId), second = JSON.stringify(secondSessionId);
  await waitFor("!document.querySelector('#refresh-sessions').disabled && !document.querySelector('#active-model').disabled", "idle before history safety fixtures");
  await evaluate(`(() => {
    const original = window.fetch; window.historySafetyListRequests = 0; window.restoreHistorySafety = () => { window.fetch = original; };
    window.fetch = async (input, options) => { if (String(input) === '/api/chat/sessions' && !options?.method) { window.historySafetyListRequests++; return new Response(JSON.stringify({error:{message:'离线历史读取失败夹具'}}), {status:503,headers:{'content-type':'application/json'}}); } return original(input,options); };
    document.querySelector('#refresh-sessions').click();
  })()`);
  await waitFor("document.querySelector('#session-list-status').textContent.includes('读取失败') && !document.querySelector('#refresh-sessions').disabled", "history failure is visible and retryable");
  result.failedListKeepsHistory = await evaluate("document.querySelectorAll('#session-list .session-item').length === 2 && !document.querySelector('#session-search').closest('label').hidden && window.historySafetyListRequests === 1");
  assert.equal(result.failedListKeepsHistory, true);
  await capture("history-read-failure-keeps-list");
  await evaluate("window.restoreHistorySafety(); document.querySelector('#refresh-sessions').click()");
  await waitFor("document.querySelector('#session-list-status').hidden && !document.querySelector('#refresh-sessions').disabled", "explicit list refresh recovers");
  result.listRetryRecovers = true;

  await evaluate(`(() => {
    const original = window.fetch; let calls = 0;
    window.fetch = async (input, options) => { if (String(input) === '/api/chat/sessions' && !options?.method && ++calls === 1) return new Promise(resolve => { window.releaseOldList = () => { window.fetch = original; resolve(new Response(JSON.stringify({sessions:[]}),{headers:{'content-type':'application/json'}})); }; }); return original(input, options); };
    document.querySelector('#refresh-sessions').click();
  })()`);
  await waitFor("typeof window.releaseOldList === 'function'", "old list response held");
  await evaluate("document.querySelector('#refresh-sessions').onclick()");
  await waitFor("!document.querySelector('#refresh-sessions').disabled && document.querySelectorAll('#session-list .session-item').length === 2", "newer refresh arrives first");
  await evaluate("window.releaseOldList()");
  result.staleListIgnored = await evaluate("document.querySelectorAll('#session-list .session-item').length === 2 && document.querySelector('#session-list-status').hidden");
  assert.equal(result.staleListIgnored, true);

  await evaluate(`(() => {
    const original = window.fetch; window.fetch = async (input, options) => { const response = await original(input,options); if (String(input) === '/api/chat/sessions/' + ${second}) return new Promise(resolve => { window.releaseSlowHistory = () => { window.fetch = original; resolve(response); }; }); return response; };
    [...document.querySelectorAll('#session-list button')].find(item => item.dataset.sessionId === ${second}).click();
  })()`);
  await waitFor("typeof window.releaseSlowHistory === 'function'", "slow conversation read");
  result.readingBlocksActionsButNotDraft = await evaluate("document.querySelector('#send-message').disabled && document.querySelector('#active-model').disabled && !document.querySelector('#message-input').disabled && !document.querySelector('#chat-flow-status').hidden && [...document.querySelectorAll('#plan-summary [data-requires-idle], #plan-summary [data-requires-ready]')].every(item=>item.disabled)");
  assert.equal(result.readingBlocksActionsButNotDraft, true);
  await evaluate("document.querySelector('#message-input').value = '慢速切换期间输入的补充草稿'; document.querySelector('#message-input').dispatchEvent(new Event('input')); window.releaseSlowHistory()");
  await waitFor(`sessionStorage.getItem('math-machine.chat-session') === ${second} && !document.querySelector('#active-model').disabled`, "slow target selection completes");
  result.slowReadDoesNotMixDrafts = await evaluate(`document.querySelector('#message-input').value === '另一个会话的草稿' && sessionStorage.getItem('math-machine.draft.' + ${first}) === '慢速切换期间输入的补充草稿'`);
  assert.equal(result.slowReadDoesNotMixDrafts, true);
  await evaluate(`[...document.querySelectorAll('#session-list button')].find(item => item.dataset.sessionId === ${first}).click()`);
  await waitFor(`sessionStorage.getItem('math-machine.chat-session') === ${first} && !document.querySelector('#active-model').disabled`, "return to original conversation");
  assert.equal(await evaluate("document.querySelector('#message-input').value"), "慢速切换期间输入的补充草稿");

  const initializer = await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const original = window.fetch; let calls = 0; window.restoreStartupSafety = () => { window.fetch = original; };
    window.startupSafety = { messageRequests: 0, reads: 0 };
    window.fetch = async (input, options) => {
      const path = String(input); if (path.endsWith('/messages') && options?.method === 'POST') window.startupSafety.messageRequests++;
      if (path === '/api/chat/sessions/' + ${first}) {
        window.startupSafety.reads++; if (++calls === 1) return new Response(JSON.stringify({error:{message:'离线恢复读取失败夹具'}}),{status:503,headers:{'content-type':'application/json'}});
        const response = await original(input,options); return new Promise(resolve=>{window.releaseStartupSafety = ()=>resolve(response);});
      }
      return original(input,options);
    };
  })();` });
  try {
    await cdp("Page.reload");
    await waitFor("document.readyState === 'complete' && !document.querySelector('#retry-session').hidden", "startup restoration failure retains the conversation and offers retry");
    result.failedRestoreRetainsContext = await evaluate(`sessionStorage.getItem('math-machine.chat-session') === ${first} && document.querySelector('#message-input').value === '慢速切换期间输入的补充草稿' && document.querySelector('#send-message').disabled && document.querySelector('#active-model').disabled && !document.querySelector('#new-chat').disabled`);
    assert.equal(result.failedRestoreRetainsContext, true);
    await evaluate("document.querySelector('#message-input').value += '（等待恢复）'; document.querySelector('#message-input').dispatchEvent(new Event('input')); document.querySelector('#chat-form').requestSubmit()");
    result.failedRestoreNeverSends = await evaluate("window.startupSafety.messageRequests === 0 && window.startupSafety.reads === 1"); assert.equal(result.failedRestoreNeverSends, true);
    await capture("restore-failure-preserves-draft");
    await evaluate("document.querySelector('#retry-session').click(); document.querySelector('#retry-session').click()");
    await waitFor("typeof window.releaseStartupSafety === 'function'", "explicit restore retry in progress");
    await evaluate("document.querySelector('#message-input').value += '（读取期间也能输入）'; document.querySelector('#message-input').dispatchEvent(new Event('input')); window.releaseStartupSafety()");
    await waitFor("document.querySelector('#retry-session').hidden && !document.querySelector('#active-model').disabled && !!document.querySelector('#messages .assistant')", "retry restores history without a model call");
    result.retryRetainsLatestDraft = await evaluate("window.startupSafety.messageRequests === 0 && window.startupSafety.reads === 2 && document.querySelector('#message-input').value === '慢速切换期间输入的补充草稿（等待恢复）（读取期间也能输入）'"); assert.equal(result.retryRetainsLatestDraft, true);
  } finally {
    await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: initializer.identifier });
    await evaluate("window.restoreStartupSafety?.()");
  }

  const providerInitializer = await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
    const original=window.fetch; window.fetch=async(input,options)=>{const response=await original(input,options);if(String(input)==='/api/chat/providers')return new Promise(resolve=>{window.releaseStartupProvider=()=>{window.fetch=original;resolve(response);};});return response;};
  })();` });
  try {
    await cdp("Page.reload");
    await waitFor("typeof window.releaseStartupProvider === 'function'", "startup provider read held");
    await evaluate("document.querySelector('#new-chat').click(); document.querySelector('#message-input').value = '我主动新建的未发送草稿'; document.querySelector('#message-input').dispatchEvent(new Event('input')); window.releaseStartupProvider()");
    await waitFor("document.querySelectorAll('#session-list .session-item').length === 2 && !document.querySelector('#active-model').disabled", "late startup does not undo the user's new conversation");
    result.lateStartupCannotReplaceNewChat = await evaluate("sessionStorage.getItem('math-machine.chat-session') === null && document.querySelector('#message-input').value === '我主动新建的未发送草稿' && document.querySelector('#messages').hidden"); assert.equal(result.lateStartupCannotReplaceNewChat, true);
  } finally { await cdp("Page.removeScriptToEvaluateOnNewDocument", { identifier: providerInitializer.identifier }); }
  await evaluate(`[...document.querySelectorAll('#session-list button')].find(item => item.dataset.sessionId === ${first}).click()`);
  await waitFor(`sessionStorage.getItem('math-machine.chat-session') === ${first} && !document.querySelector('#active-model').disabled && !!document.querySelector('.task-open')`, "original conversation remains accessible");
  await evaluate(`document.querySelector('#message-input').value = ${JSON.stringify(before)}; document.querySelector('#message-input').dispatchEvent(new Event('input'))`);
  return result;
}
