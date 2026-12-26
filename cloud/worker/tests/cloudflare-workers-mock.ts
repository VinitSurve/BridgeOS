export class DurableObject<T = unknown> {
  protected ctx: DurableObjectState;
  protected env: T;

  constructor(ctx: DurableObjectState, env: T) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(_request: Request): Promise<Response> {
    return new Response("Not implemented", { status: 501 });
  }
  async webSocketMessage(_ws: WebSocket, _message: string | ArrayBuffer): Promise<void> {}
  async webSocketClose(_ws: WebSocket): Promise<void> {}
  async webSocketError(_ws: WebSocket): Promise<void> {}
  async alarm(): Promise<void> {}
}
