import { startRenderer } from './bootstrap/start-renderer';
import { showRecovery } from './recovery/show-recovery';

const container = document.getElementById('app');
if (!container) throw new Error('缺少界面挂载节点');

try {
  const dispose = startRenderer(container);
  window.addEventListener('beforeunload', dispose, { once: true });
  import.meta.hot?.dispose(() => {
    window.removeEventListener('beforeunload', dispose);
    dispose();
  });
} catch (error) {
  showRecovery(container, error);
}
