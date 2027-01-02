

export function initHeader() {
    const header = document.createElement('header');
    header.id = 'header-container';


        const innerNav = `
            <!--<a href="./compressor" es-translation="Compresor de Video">Video Compress</a>-->
            <!--<a href="./conversor" es-translation="Conversor de Multimedia">Media Conversor</a>-->
            <!--<a href="./mp4-to-mp3" es-translation="MP4 a MP3">MP4 to MP3</a>-->
            <a href="/index" es-translation="Inicio">Home</a>
            <p>|</p>
            <a href="/InfoQueue/queue" es-translation="Cola de procesamiento">Processer queue</a>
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

        // Add the 'selected' class to the current link
        const currentPage = window.location.pathname;
        document.querySelectorAll('nav a, .mobile-menu a').forEach(link => {
            if (link.getAttribute('href') === currentPage) {
                link.classList.add('selected');
            }
        });

        // Select all dropdowns
        const dropdowns = document.querySelectorAll('.dropdown');

        dropdowns.forEach(dropdown => {
            const dropdownMenu = dropdown.querySelector('.dropdown-menu');

            // Attach a mouseenter event to the main dropdown
            dropdown.addEventListener('mouseenter', function () {
                dropdownMenu.classList.add('show');
            });

            // Attach a mouseleave event to the main dropdown
            dropdown.addEventListener('mouseleave', function () {
                dropdownMenu.classList.remove('show');
            });
        });

        // Select all submenus
        const subDropdowns = document.querySelectorAll('.dropdown-menu .dropdown');

        subDropdowns.forEach(subDropdown => {
            const subDropdownMenu = subDropdown.querySelector('.dropdown-menu');

            // Attach mouseenter events to the submenus
            subDropdown.addEventListener('mouseenter', function () {
                subDropdownMenu.classList.add('show');

                // Check whether the submenu goes off-screen
                const rect = subDropdownMenu.getBoundingClientRect();
                if (rect.right > window.innerWidth) {
                    subDropdownMenu.style.left = 'auto'; // Clears the 'left' property
                    subDropdownMenu.style.right = '100%'; // Switch to the left of the main menu
                } else {
                    subDropdownMenu.style.left = '100%'; // Keep the position on the right
                    subDropdownMenu.style.right = 'auto'; // Make sure 'right' is disabled
                }
            });

            // Attach mouseleave events to the submenus
            subDropdown.addEventListener('mouseleave', function () {
                subDropdownMenu.classList.remove('show');
            });
        });


        const UPDATE_CACHE_KEY = "last_update_check";
        const UPDATE_CACHE_TIME = 60 * 60 * 1000; // 1 hour
        let pendingUpdate = null;
        let checking = false;

        const updateBtn = document.getElementById("check-updates-btn");

        /**
         * Only visibility and the tooltip are toggled: translations.js rewrites
         * the `innerHTML` of `es-translation` elements every 50 ms, so any text
         * written there would be lost immediately.
         */
        const setButton = (visible, title) => {
            const btn = document.getElementById("check-updates-btn");
            if (!btn) return;
            btn.style.display = visible ? "" : "none";
            if (title) btn.title = title;
        };

        updateBtn.addEventListener("click", async () => {
            if (checking) return;

            // Without `pendingUpdate` the previous check failed (no network, or
            // no published artifacts): the button retries it.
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
                // Without this catch the promise dies silently and the button
                // stays in "downloading" forever.
                console.error("[updater] download/install failed", err);
                checking = false;
                setButton(true, "Download failed - click to retry");
                alert(`Could not install the update:\n${err}`);
            }
        });

        async function checkForUpdates(force = false) {
            if (checking) return;

            // The updater backend does not exist in the standalone build (it
            // was a Tauri API): `check` would throw a ReferenceError on every
            // page load. Bail out quietly instead.
            if (typeof check !== "function") return;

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
                // Happens if the endpoint does not exist, there is no network,
                // or the tauri.conf.json public key is still the placeholder.
                console.warn("[updater] Check failed", err);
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