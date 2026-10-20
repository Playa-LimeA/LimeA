const { app, utilityProcess } = require('electron');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');

app.whenReady().then(() => {
  const directory = process.env.LIMEA_DATABASE_TEST_DIR;
  const scenario = process.env.LIMEA_DATABASE_TEST_SCENARIO;
  const progress = [];
  let fatal;
  let acknowledged = false;
  let stopped = false;
  let ready = false;
  const child = utilityProcess.fork(join(__dirname, 'main/backend.cjs'), [directory], {
    stdio: 'pipe',
  });
  child.stdout?.pipe(process.stdout, { end: false });
  child.stderr?.pipe(process.stderr, { end: false });
  const watchdog = setTimeout(() => {
    child.kill();
    app.exit(2);
  }, 20_000);
  child.on('message', (message) => {
    if (message.type === 'database-progress') progress.push(message.value);
    else if (message.type === 'ready') {
      ready = true;
      child.postMessage({ type: 'shutdown' });
    } else if (message.type === 'fatal') {
      fatal = message.error;
      child.postMessage({ type: 'shutdown' });
    } else if (message.type === 'closed') {
      stopped = true;
      acknowledged = !message.error;
      child.postMessage({ type: 'finish' });
    }
  });
  child.once('exit', (code) => {
    clearTimeout(watchdog);
    writeFileSync(
      join(directory, 'electron-report.json'),
      JSON.stringify({ progress, fatal, acknowledged, stopped, ready, code }),
    );
    app.exit(stopped ? 0 : 1);
  });
  if (scenario === 'early-stop') child.postMessage({ type: 'shutdown' });
});
