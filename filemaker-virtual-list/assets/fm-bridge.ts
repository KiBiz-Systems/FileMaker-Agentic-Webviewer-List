// A minimal async bridge from a web viewer page to FileMaker, for apps that don't have one.
//
// Page → FileMaker: FileMaker.PerformScriptWithOption ( script, parameter, "0" ), with a
// requestID added to the JSON parameter.
// FileMaker → page: the script ends with
//   Set Variable [ $result ; JSONSetElement ( $result ; "requestID" ; JSONGetElement ( Get ( ScriptParameter ) ; "requestID" ) ; JSONString ) ]
//   Perform JavaScript in Web Viewer [ Object Name: "web" ; Function Name: "fmReply" ; Parameters: $result ]
// where $result is { errorCode, message, data }. The promise resolves with `data` when
// errorCode is 0 and rejects with an FmError otherwise.
//
// Needs FileMaker 19 or later (PerformScriptWithOption, Perform JavaScript in Web Viewer).

declare global {
  interface Window {
    FileMaker?: {
      PerformScript: (name: string, parameter?: string) => void;
      PerformScriptWithOption: (
        name: string,
        parameter: string,
        option: string
      ) => void;
    };
    fmReply?: (resultJSON: string) => void;
  }
}

export class FmError extends Error {
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message || "FileMaker could not complete the request.");
    this.name = "FmError";
    this.code = code;
    this.data = data;
  }
}

interface Pending {
  resolve: (data: unknown) => void;
  reject: (error: Error) => void;
  timer: number;
}

const pending = new Map<string, Pending>();
let counter = 0;
const nextRequestId = () => {
  counter += 1;
  return `r${Date.now().toString(36)}-${counter}`;
};

// FileMaker calls this with the script's JSON result.
window.fmReply = (resultJSON: string) => {
  let result: {
    requestID?: string;
    errorCode?: number | string;
    message?: string;
    data?: unknown;
  };
  try {
    result = JSON.parse(resultJSON);
  } catch {
    return;
  }
  const entry = result.requestID ? pending.get(result.requestID) : undefined;
  if (!(entry && result.requestID)) {
    return;
  }
  pending.delete(result.requestID);
  window.clearTimeout(entry.timer);
  const code = Number(result.errorCode);
  if (code === 0) {
    entry.resolve(result.data ?? {});
  } else {
    entry.reject(
      new FmError(Number.isNaN(code) ? -9 : code, result.message ?? "", result.data)
    );
  }
};

/** The FileMaker object is injected shortly after the page loads; wait for it. */
const waitForFileMaker = async (timeoutMs = 5000) => {
  const started = Date.now();
  while (!window.FileMaker) {
    if (Date.now() - started > timeoutMs) {
      throw new FmError(-9, "This page is not running inside a FileMaker web viewer.");
    }
    // eslint-disable-next-line no-await-in-loop
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return window.FileMaker;
};

/** Run a FileMaker script with a JSON parameter and resolve with its `data`. */
export const fmCall = async <T = Record<string, unknown>>(
  script: string,
  payload: Record<string, unknown> = {},
  timeoutMs = 30_000
): Promise<T> => {
  const fm = await waitForFileMaker();
  const requestID = nextRequestId();
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(requestID);
      reject(new FmError(-9, "FileMaker took too long to answer."));
    }, timeoutMs);
    pending.set(requestID, {
      reject,
      resolve: (data) => resolve(data as T),
      timer,
    });
    // Option "0": continue (queue behind any running script) — never interrupts one.
    fm.PerformScriptWithOption(
      script,
      JSON.stringify({ ...payload, requestID }),
      "0"
    );
  });
};
