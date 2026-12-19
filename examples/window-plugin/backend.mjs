// Both windows read the same timer. Counting continues when every window is closed.
export function apply(context) {
  let elapsed = 0;
  let started = null;
  function snapshot() {
    return {
      elapsed: elapsed + (started === null ? 0 : performance.now() - started),
      running: started !== null,
    };
  }
  context.commands.register('read', snapshot);
  context.commands.register('toggle', () => {
    if (started === null) started = performance.now();
    else {
      elapsed = snapshot().elapsed;
      started = null;
    }
    return snapshot();
  });
  context.commands.register('reset', () => {
    started = null;
    elapsed = 0;
    return snapshot();
  });
}
