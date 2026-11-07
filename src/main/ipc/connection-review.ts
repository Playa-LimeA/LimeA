import {
  ConnectionError,
  connectionViewSchema,
  type ConnectionRequest,
  type ConnectionView,
} from '../../shared/contracts/connections.ts';

/** Called only by the main-process bridge. Confirmation receives the saved request. */
export async function reviewAndResolveWrite(
  input: ConnectionRequest & { request: { action: 'resolve-unknown'; executionId: string } },
  request: (input: ConnectionRequest) => Promise<unknown>,
  confirm: (entry: NonNullable<ConnectionView['unknownWrites']>[number]) => Promise<boolean>,
  revalidate: () => void,
): Promise<ConnectionView> {
  const review = connectionViewSchema.parse(
    await request({ ...input, request: { action: 'review-unknown' } }),
  );
  const record = review.unknownWrites?.find(
    (entry) => entry.executionId === input.request.executionId,
  );
  if (!record) throw new ConnectionError('connection-resolution-unavailable');
  if (!(await confirm(record))) throw new ConnectionError('connection-resolution-cancelled');
  revalidate();
  return connectionViewSchema.parse(await request(input));
}
