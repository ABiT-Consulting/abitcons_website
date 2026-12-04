/**
 * Owns browser authentication request generations. Abort is only an optimization:
 * every continuation also checks its exact generation and captured session token.
 * No credential, token or role is written to storage by this helper.
 */
export function createSupportSessionGate({
  readToken, createController = () => new AbortController(),
} = {}) {
  if (typeof readToken !== "function" || typeof createController !== "function")
    throw new Error("Current session and request cancellation are required.");
  let epoch = 0, trackedToken = readToken() || "", signIn = null, workspace = null;
  const contexts = new WeakMap();
  const abort = work => { if (work) work.controller.abort(); };
  const reset = (token = readToken() || "") => {
    epoch++;
    abort(signIn); abort(workspace);
    signIn = null; workspace = null; trackedToken = token;
  };
  const observeToken = ({ force = false } = {}) => {
    const token = readToken() || "";
    if (force || token !== trackedToken) { reset(token); return true; }
    return false;
  };
  const currentSignIn = work => signIn === work && work.epoch === epoch &&
    !work.controller.signal.aborted && (readToken() || "") === work.expectedToken;
  const currentWorkspace = work => workspace === work && work.epoch === epoch &&
    !work.controller.signal.aborted && (readToken() || "") === work.token;
  const beginSignIn = () => {
    observeToken();
    if (signIn) return null;
    // A deliberate new sign-in supersedes older workspace reads immediately.
    reset(trackedToken);
    const work = { epoch, expectedToken: trackedToken, controller: createController() };
    signIn = work;
    const context = Object.freeze({ signal: work.controller.signal,
      isCurrent: () => currentSignIn(work) });
    contexts.set(context, work);
    return context;
  };
  const commitSignIn = (context, token, publish) => {
    const work = contexts.get(context);
    if (!work || !currentSignIn(work)) return false;
    if (typeof token !== "string" || !token || typeof publish !== "function")
      throw new Error("An exact verified session and synchronous publisher are required.");
    trackedToken = token; work.expectedToken = token;
    try { publish(); }
    catch (error) {
      trackedToken = readToken() || ""; work.expectedToken = trackedToken;
      throw error;
    }
    return currentSignIn(work);
  };
  const finishSignIn = context => {
    const work = contexts.get(context);
    if (!work || !currentSignIn(work)) return false;
    signIn = null;
    return true;
  };
  const runWorkspace = (token, load, { replace = false } = {}) => {
    observeToken();
    if (!token || token !== (readToken() || "")) return Promise.resolve({ superseded: true });
    if (typeof load !== "function") throw new Error("A token-bound workspace loader is required.");
    if (!replace && workspace?.pending && workspace.token === token && currentWorkspace(workspace))
      return workspace.promise;
    abort(workspace);
    const work = { epoch, token, controller: createController(), pending: true,
      primaryPending: true, backgroundCount: 0, promise: null };
    workspace = work;
    const settle = () => {
      if (workspace === work && !work.primaryPending && work.backgroundCount === 0) work.pending = false;
    };
    const context = Object.freeze({ token, signal: work.controller.signal,
      isCurrent: () => currentWorkspace(work),
      // Personal data may finish after the verified shell becomes usable. Keep
      // same-token refresh events coalesced without delaying the primary result.
      hold(promise) {
        if (!currentWorkspace(work)) return;
        work.backgroundCount++;
        const complete = () => { work.backgroundCount--; settle(); };
        Promise.resolve(promise).then(complete, complete);
      },
    });
    work.promise = Promise.resolve().then(() => currentWorkspace(work)
      ? load(context) : { superseded: true }).finally(() => {
      work.primaryPending = false; settle();
    });
    return work.promise;
  };
  return Object.freeze({ observeToken, reset, beginSignIn, commitSignIn, finishSignIn, runWorkspace,
    signInPending: () => Boolean(signIn),
    workspacePending: () => Boolean(workspace?.pending && currentWorkspace(workspace)) });
}
