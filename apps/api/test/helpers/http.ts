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
