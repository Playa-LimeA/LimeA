import { startMain } from './bootstrap/start-main';
import { handleStartupFailure } from './bootstrap/startup-failure';

void startMain().catch(handleStartupFailure);
