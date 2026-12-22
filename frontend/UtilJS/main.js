// The logger is installed as a side effect of importing it (see logger.js), and
// ES imports are evaluated in order: logger.js -> translations.js ->
// bridge.js. bridge.js depends on logger.js, so by the time it runs its
// top-level code the console hook is already in place and no startup message
// is lost.
import './logger.js';
import { initTranslations } from './translations.js';

initTranslations();

import './bridge.js';