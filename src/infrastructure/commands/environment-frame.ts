import { Transform, type TransformCallback } from 'node:stream';
import { z } from 'zod';

const schema = z
  .object({ path: z.string().max(32768).nullable(), account: z.string().max(512) })
  .strict();
/** 只消费一次、随机标记的启动环境帧；其他字节原样进入受控日志。 */
export class EnvironmentFrame extends Transform {
  private pending = Buffer.alloc(0);
  private complete = false;
  private readonly marker: Buffer;
  private readonly received: (value: z.infer<typeof schema>) => void;
  constructor(nonce: string, received: (value: z.infer<typeof schema>) => void) {
    super();
    this.received = received;
    this.marker = Buffer.from(`\x1eLIMEA_${nonce}:`);
  }
  override _transform(chunk: Buffer, _encoding: BufferEncoding, callback: TransformCallback) {
    try {
      if (this.complete) return callback(null, chunk);
      this.pending = Buffer.concat([this.pending, chunk]);
      const start = this.pending.indexOf(this.marker);
      if (start < 0) {
        const emit = Math.max(0, this.pending.length - this.marker.length + 1);
        if (emit) this.push(this.pending.subarray(0, emit));
        this.pending = this.pending.subarray(emit);
      } else {
        if (start) this.push(this.pending.subarray(0, start));
        this.pending = this.pending.subarray(start);
        const end = this.pending.indexOf(31, this.marker.length);
        if (end >= 0) {
          const frame = this.pending.subarray(this.marker.length, end);
          if (frame.length > 65536) throw new Error('environment-frame-too-large');
          const lines = frame.toString('utf8').split(/\r?\n/);
          const value: unknown =
            lines[0]?.trim() === 'CMD'
              ? {
                  path: lines.find((line) => /^path=/i.test(line))?.slice(5) ?? null,
                  account:
                    lines
                      .slice(1)
                      .find((line) => line.trim() && !/^path(?:ext)?=/i.test(line))
                      ?.trim() ?? 'unknown',
                }
              : JSON.parse(Buffer.from(frame.toString('ascii'), 'base64').toString('utf8'));
          this.received(schema.parse(value));
          this.complete = true;
          this.push(this.pending.subarray(end + 1));
          this.pending = Buffer.alloc(0);
        } else if (this.pending.length > 65536 + this.marker.length)
          throw new Error('environment-frame-too-large');
      }
      callback();
    } catch (error) {
      callback(error instanceof Error ? error : new Error('environment-frame-invalid'));
    }
  }
  override _flush(callback: TransformCallback) {
    if (this.pending.length) this.push(this.pending);
    callback();
  }
}
