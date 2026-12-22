

export function initHeader() {
    const header = document.createElement('header');
    header.id = 'header-container';


        const innerNav = `
            <!--<a href="./compressor.html" es-translation="Compresor de Video">Video Compress</a>-->
            <!--<a href="./conversor.html" es-translation="Conversor de Multimedia">Media Conversor</a>-->
            <!--<a href="./mp4-to-mp3.html" es-translation="MP4 a MP3">MP4 to MP3</a>-->
            <a href="/index.html" es-translation="Inicio">Home</a>
            <p>|</p>
            <a href="/InfoQueue/queue.html" es-translation="Cola de procesamiento">Processer queue</a>
            <button style="display:none" id="check-updates-btn" class="header-update-btn" es-translation="Actualización Disponible">Update Available</button>
        `


        header.innerHTML = `
            <div class="header-container-inner">
                <p class="headertitle" es-translation="Herramientas de Video de Berto">Bert's Video Tools</p>

                <nav class="navbar">
                    ${innerNav}
                </nav>

                <!-- Language Selector -->
                <select class="LanguageSelect" aria-label="Select language">
                    <option value="en" es-translation="English">English</option>
                    <option value="es" es-translation="Español">Español</option>
                </select>

                <!-- Menu button for mobile view -->
                <span class="menu-toggle" onclick="toggleMenu()">☰</span>
            </div>

            <!-- Mobile menu overlay -->
            <div class="mobile-menu">
                ${innerNav}
            </div>
        `

        document.body.prepend(header);

        // Añadir la clase 'selected' al enlace actual
        const currentPage = window.location.pathname;
        document.querySelectorAll('nav a, .mobile-menu a').forEach(link => {
            if (link.getAttribute('href') === currentPage) {
                link.classList.add('selected');
            }
        });

        // Selecciona todos los dropdowns
        const dropdowns = document.querySelectorAll('.dropdown');

        dropdowns.forEach(dropdown => {
            const dropdownMenu = dropdown.querySelector('.dropdown-menu');

            // Agrega evento mouseenter al dropdown principal
            dropdown.addEventListener('mouseenter', function () {
                dropdownMenu.classList.add('show');
            });

            // Agrega evento mouseleave al dropdown principal
            dropdown.addEventListener('mouseleave', function () {
                dropdownMenu.classList.remove('show');
            });
        });

        // Selecciona todos los submenús
        const subDropdowns = document.querySelectorAll('.dropdown-menu .dropdown');

        subDropdowns.forEach(subDropdown => {
            const subDropdownMenu = subDropdown.querySelector('.dropdown-menu');

            // Agrega evento mouseenter a los submenús
            subDropdown.addEventListener('mouseenter', function () {
                subDropdownMenu.classList.add('show');

                // Comprobar si el submenú se sale de la pantalla
                const rect = subDropdownMenu.getBoundingClientRect();
                if (rect.right > window.innerWidth) {
                    subDropdownMenu.style.left = 'auto'; // Anula la propiedad 'left'
                    subDropdownMenu.style.right = '100%'; // Cambia a la izquierda del menú principal
                } else {
                    subDropdownMenu.style.left = '100%'; // Mantiene la posición a la derecha
                    subDropdownMenu.style.right = 'auto'; // Asegúrate de que 'right' esté desactivado
                }
            });

            // Agrega evento mouseleave a los submenús
            subDropdown.addEventListener('mouseleave', function () {
                subDropdownMenu.classList.remove('show');
            });
        });


        const UPDATE_CACHE_KEY = "last_update_check";
        const UPDATE_CACHE_TIME = 60 * 60 * 1000; // 1 hora
        let pendingUpdate = null;
        let checking = false;

        const updateBtn = document.getElementById("check-updates-btn");

        /**
         * Solo se alterna la visibilidad y el tooltip: translations.js reescribe
         * el `innerHTML` de los elementos con `es-translation` cada 50 ms, asi que
         * escribir ahi el texto se perderia de inmediato.
         */
        const setButton = (visible, title) => {
            const btn = document.getElementById("check-updates-btn");
            if (!btn) return;
            btn.style.display = visible ? "" : "none";
            if (title) btn.title = title;
        };

        updateBtn.addEventListener("click", async () => {
            if (checking) return;

            // Sin `pendingUpdate` la comprobacion anterior fallo (sin red, o sin
            // artefactos publicados): el boton sirve para reintentarla.
            if (!pendingUpdate) {
                await checkForUpdates(true);
                return;
            }

            const install = confirm(
                `Version ${pendingUpdate.version} is available.\n\nInstall now?`
            );

            if (!install) return;

            checking = true;
            setButton(true, `Downloading ${pendingUpdate.version}...`);

            try {
                let downloaded = 0;
                let total = 0;
                await pendingUpdate.downloadAndInstall((event) => {
                    if (event.event === "Started") {
                        total = event.data?.contentLength || 0;
                    } else if (event.event === "Progress") {
                        downloaded += event.data?.chunkLength || 0;
                        if (total > 0) {
                            const pct = Math.min(100, Math.round((downloaded / total) * 100));
                            setButton(true, `Downloading ${pct}%`);
                        }
                    }
                });
                location.reload();
            } catch (err) {
                // Sin este catch la promesa moria en silencio y el boton se
                // quedaba en "descargando" para siempre.
                console.error("[updater] download/install failed", err);
                checking = false;
                setButton(true, "Download failed - click to retry");
                alert(`Could not install the update:\n${err}`);
            }
        });

        async function checkForUpdates(force = false) {
            if (checking) return;

            const now = Date.now();
            const lastCheck = Number(localStorage.getItem(UPDATE_CACHE_KEY) || 0);

            if (!force && (now - lastCheck) < UPDATE_CACHE_TIME) {
                return;
            }

            localStorage.setItem(UPDATE_CACHE_KEY, now.toString());
            checking = true;

            try {
                const update = await check();

                if (!update) {
                    console.log("[updater] No updates available.");
                    return;
                }
                console.log(`[updater] Available version: ${update.version}`);

                pendingUpdate = update;
                setButton(true, `Install version ${update.version}`);
            } catch (err) {
                // Ocurre si el endpoint no existe, no hay red, o la clave publica
                // de tauri.conf.json sigue siendo el placeholder "TU_PUBLIC_KEY".
                console.warn("[updater] Comprobacion fallida", err);
            } finally {
                checking = false;
            }
        }

        checkForUpdates();

    // Toggle mobile menu
    function toggleMenu() {
        const mobileMenu = document.querySelector('.mobile-menu');
        mobileMenu.classList.toggle('active');
    }
}