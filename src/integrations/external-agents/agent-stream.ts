import { Readable, Writable } from 'node:stream';
import { ndJsonStream } from '@agentclientprotocol/sdk';
import type { AgentProtocolTurn } from './protocol-types.ts';

export function externalAgentStream(output: AgentProtocolTurn['output']) {
  return ndJsonStream(
    Writable.toWeb(output.stdin),
    Readable.toWeb(output.stdout) as ReadableStream<Uint8Array>,
    { maxMessageBytes: 2 * 1024 * 1024 },
  );
}

export const agentWireTimeoutMs = 30_000;
