/**
 * Type declarations of the `denotask` import specifier (`api/handler.ts`) for the editor
 * (`monaco.languages.typescript.typescriptDefaults.addExtraLib`). Kept in sync with
 * `api/handler.ts` and `types.ts` by `tests/unit/adminDts.test.ts`.
 */
export const DENOTASK_DTS = `declare module 'denotask' {
  /** Any HTTP method is forwarded; the common ones are listed for autocompletion. */
  export type HttpMethod =
    | 'GET'
    | 'HEAD'
    | 'POST'
    | 'PUT'
    | 'PATCH'
    | 'DELETE'
    | 'OPTIONS'
    | (string & {});

  export enum HttpStatus {
    OK = 200,
    CREATED = 201,
    ACCEPTED = 202,
    NO_CONTENT = 204,
    BAD_REQUEST = 400,
    UNAUTHORIZED = 401,
    FORBIDDEN = 403,
    NOT_FOUND = 404,
    METHOD_NOT_ALLOWED = 405,
    MISSDIRECTED_REQUEST = 421,
    INTERNAL_SERVER_ERROR = 500,
    BAD_GATEWAY = 502,
    SERVICE_UNAVAILABLE = 503,
    GATEWAY_TIMEOUT = 504,
  }

  /** The request a task callback receives. */
  export type DenotaskRequest = {
    url: URL;
    method: HttpMethod;
    headers: Headers;
    /** Parsed JSON for JSON content types, a string for text-like bodies, else undefined. */
    body: unknown;
    /** The raw body bytes as base64, set whenever the request has a body. */
    bodyBase64?: string;
  };

  /**
   * - \`payload\`: a string is sent as is, a Uint8Array/ArrayBuffer as raw bytes, any other value
   *   as JSON (default mime \`application/json\`)
   * - \`encoding: 'base64'\`: \`payload\` is the base64 of the raw response bytes
   * - \`headers\`: extra response headers; \`mime\` wins over a \`content-type\` header. An
   *   array value sends the header once per entry (e.g. several \`set-cookie\` headers).
   * - \`payload\` may be left out for responses without a body (e.g. \`204\`, redirects)
   */
  export type DenotaskResponse = {
    mime: string;
    status: HttpStatus | number;
    payload?: unknown;
    headers?: Record<string, string | string[]>;
    encoding?: 'base64';
  };

  export type SimpleDenotaskResponse = Omit<DenotaskResponse, 'mime'> & { mime?: string };

  export type Callback = (
    request: DenotaskRequest,
  ) => SimpleDenotaskResponse | Promise<SimpleDenotaskResponse>;

  /** Registers the function that answers the request. */
  export function handleRequest(handler: Callback): void;

  /** Absolute path of the function folder. */
  export const CWD: string;
}
`;
