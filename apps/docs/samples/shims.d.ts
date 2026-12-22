/**
 * Just enough of the frameworks to type-check the samples without installing
 * them. What matters here is how the samples use @paylix/sdk.
 */
declare module "express" {
  interface Request {
    body: any;
    headers: Record<string, string | undefined>;
  }
  interface Response {
    status(code: number): Response;
    json(body: unknown): Response;
    send(body?: string): Response;
    redirect(status: number, url: string): void;
  }
  type Handler = (req: Request, res: Response) => unknown;
  type Middleware = { middleware: true };
  interface App {
    get(path: string, handler: Handler): void;
    post(path: string, ...handlers: (Handler | Middleware)[]): void;
    use(middleware: Middleware): void;
    listen(port: number): void;
  }
  function express(): App;
  namespace express {
    function json(): Middleware;
    function raw(options: { type: string }): Middleware;
  }
  export default express;
}

declare module "fastify" {
  interface Request {
    body: unknown;
    headers: Record<string, string | undefined>;
  }
  interface Reply {
    code(status: number): Reply;
    send(body?: unknown): Reply;
  }
  interface App {
    addContentTypeParser(
      type: string,
      options: { parseAs: "string" },
      parser: (request: Request, body: string, done: (error: Error | null, body?: unknown) => void) => void,
    ): void;
    post(path: string, handler: (request: Request, reply: Reply) => unknown): void;
    listen(options: { port: number }): Promise<string>;
  }
  export default function fastify(): App;
}

declare module "@sveltejs/kit" {
  export function redirect(status: number, url: string): never;
  export function fail(status: number, data: Record<string, unknown>): unknown;
}

declare module "$env/dynamic/private" {
  export const env: Record<string, string | undefined>;
}

declare module "h3" {
  export interface H3Event {
    method: string;
  }
  export function defineEventHandler<T>(handler: (event: H3Event) => T): (event: H3Event) => T;
  export function readBody<T>(event: H3Event): Promise<T>;
  export function readRawBody(event: H3Event): Promise<string | undefined>;
  export function getHeader(event: H3Event, name: string): string | undefined;
  export function createError(options: { statusCode: number; message: string }): Error;
}
