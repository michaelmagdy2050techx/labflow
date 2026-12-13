import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

/** A browser-like client bound to one Host: keeps host-only cookies and the CSRF token. */
export class HostClient {
  readonly cookies = new Map<string, string>();
  csrf: string | null = null;

  constructor(
    private readonly app: INestApplication,
    readonly host: string,
  ) {}

  private store(res: request.Response): void {
    const set = res.headers['set-cookie'] as unknown as string[] | undefined;
    for (const c of set ?? []) {
      const [pair] = c.split(';');
      const [name, ...rest] = pair!.split('=');
      const value = rest.join('=');
      if (!value || /Expires=Thu, 01 Jan 1970/i.test(c)) this.cookies.delete(name!);
      else this.cookies.set(name!, value);
    }
  }

  private cookieHeader(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async get(path: string, headers: Record<string, string> = {}): Promise<request.Response> {
    const res = await request(this.app.getHttpServer()).get(path).set('Host', this.host).set('Cookie', this.cookieHeader()).set(headers);
    this.store(res);
    return res;
  }

  post(path: string, body?: object, headers: Record<string, string> = {}): Promise<request.Response> {
    return this.write('post', path, body, headers);
  }

  put(path: string, body?: object | unknown[], headers: Record<string, string> = {}): Promise<request.Response> {
    return this.write('put', path, body, headers);
  }

  patch(path: string, body?: object, headers: Record<string, string> = {}): Promise<request.Response> {
    return this.write('patch', path, body, headers);
  }

  delete(path: string, headers: Record<string, string> = {}): Promise<request.Response> {
    return this.write('delete', path, undefined, headers);
  }

  /** Like get/post, with the body kept as raw bytes (downloads: PDF, ZPL). */
  async download(path: string, body?: object): Promise<request.Response & { body: Buffer }> {
    const binary = (res: NodeJS.ReadableStream & { setEncoding(e: string): void }, cb: (err: Error | null, body: Buffer) => void) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    };
    let req;
    if (body) {
      if (!this.csrf) this.csrf = (await this.get('/api/v1/auth/csrf')).body.csrfToken as string;
      req = request(this.app.getHttpServer()).post(path).set('x-csrf-token', this.csrf).send(body);
    } else {
      req = request(this.app.getHttpServer()).get(path);
    }
    const res = await req.set('Host', this.host).set('Cookie', this.cookieHeader()).buffer(true).parse(binary as never);
    this.store(res);
    return res as request.Response & { body: Buffer };
  }

  private async write(method: 'post' | 'put' | 'patch' | 'delete', path: string, body: object | unknown[] | undefined, headers: Record<string, string>): Promise<request.Response> {
    if (!this.csrf) {
      const r = await this.get('/api/v1/auth/csrf');
      this.csrf = r.body.csrfToken as string;
    }
    const res = await request(this.app.getHttpServer())
      [method](path)
      .set('Host', this.host)
      .set('Cookie', this.cookieHeader())
      .set('x-csrf-token', this.csrf)
      .set(headers)
      .send(body ?? {});
    this.store(res);
    return res;
  }
}
