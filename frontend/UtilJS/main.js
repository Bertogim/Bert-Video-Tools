// El logger se instala como efecto secundario de importarlo (ver logger.js), y
// los imports de ES se evaluan en orden: logger.js -> translations.js ->
// bridge.js. bridge.js depende de logger.js, asi que para cuando ejecuta su
// codigo de nivel superior el hook de la consola ya esta puesto y no se pierde
// ni un mensaje del arranque.
import './logger.js';
import { initTranslations } from './translations.js';

initTranslations();

import './bridge.js';