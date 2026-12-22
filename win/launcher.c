/* Bert Video Tools launcher for Windows.
 *
 * A minimal exe (~20 KB) that looks for Node.js and launches "node server.js"
 * from its own folder. The app lives in the tray and opens the browser; this
 * launcher opens no console window (compiled with -mwindows) and waits until
 * the app exits.
 *
 * node.exe lookup order:
 *   1. runtime\node.exe next to the launcher (portable, shipped in the ZIP)
 *   2. node.exe on the PATH
 *   3. C:\Program Files\nodejs\node.exe (official installer)
 * Si no hay Node, avisa con un dialogo y abre https://nodejs.org.
 */
#include <windows.h>
#include <shlobj.h>
#include <stdio.h>
#include <string.h>

static BOOL fileExists(const char *p) {
    return GetFileAttributesA(p) != INVALID_FILE_ATTRIBUTES;
}

static void exeDir(char *out, DWORD size) {
    GetModuleFileNameA(NULL, out, size);
    char *slash = strrchr(out, '\\');
    if (slash) *slash = '\0';
}

int WINAPI WinMain(HINSTANCE hInst, HINSTANCE hPrev, LPSTR lpCmdLine, int nCmdShow) {
    (void)hInst; (void)hPrev; (void)lpCmdLine; (void)nCmdShow;

    char dir[MAX_PATH], node[MAX_PATH];
    exeDir(dir, MAX_PATH);

    /* 1) portable node from the ZIP */
    snprintf(node, MAX_PATH, "%s\\runtime\\node.exe", dir);
    /* 1b) bare node.exe next to the launcher */
    if (!fileExists(node)) snprintf(node, MAX_PATH, "%s\\node.exe", dir);
    /* 2) node on the PATH */
    if (!fileExists(node) && SearchPathA(NULL, "node.exe", NULL, MAX_PATH, node, NULL) == 0) {
        /* 3) official installer */
        snprintf(node, MAX_PATH, "C:\\Program Files\\nodejs\\node.exe");
        if (!fileExists(node)) {
            MessageBoxA(NULL,
                "No se encontro Node.js.\n\n"
                "Instalalo desde https://nodejs.org y vuelve a abrir Bert Video Tools.",
                "Bert Video Tools", MB_ICONERROR | MB_OK);
            ShellExecuteA(NULL, "open", "https://nodejs.org", NULL, NULL, SW_SHOWNORMAL);
            return 1;
        }
    }

    char cmd[MAX_PATH * 2];
    snprintf(cmd, sizeof(cmd), "\"%s\" server.js", node);

    STARTUPINFOA si;
    PROCESS_INFORMATION pi;
    ZeroMemory(&si, sizeof(si)); si.cb = sizeof(si);
    ZeroMemory(&pi, sizeof(pi));
    /* CREATE_NO_WINDOW: server.js prints logs the user does not care about. */
    if (!CreateProcessA(node, cmd, NULL, NULL, FALSE, CREATE_NO_WINDOW, NULL, dir, &si, &pi)) {
        MessageBoxA(NULL, "No se pudo iniciar Node.js.", "Bert Video Tools", MB_ICONERROR | MB_OK);
        return 1;
    }
    CloseHandle(pi.hThread);
    WaitForSingleObject(pi.hProcess, INFINITE);
    DWORD code = 1;
    GetExitCodeProcess(pi.hProcess, &code);
    CloseHandle(pi.hProcess);
    return (int)code;
}
