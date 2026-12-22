/**
 * @module VscodePartsWidget
 * Widget de barras de progreso estilo VS Code dark, con dropdowns.
 * Encapsula su CSS para minimizar conflictos y permite añadir/actualizar partes dinámicamente.
 */
export class VscodePartsWidget {
    /**
     * Crea una instancia del widget y lo inserta dentro del elemento padre dado.
     * @param {HTMLElement} parentElement - Contenedor donde se montará el widget.
     * @throws {Error} Si no se pasa un elemento padre válido.
     */
    constructor(parentElement) {
        if (!parentElement) throw new Error("Parent element requerido para VscodePartsWidget");

        // Crear nodo raíz
        this.root = document.createElement("div");
        this.root.className = "vscode-parts-widget";
        this.root.innerHTML = `
      <div class="parts-container"></div>
      <!--<span class="label">texto</span>-->
    `;
        parentElement.appendChild(this.root);
        this.partsContainer = this.root.querySelector(".parts-container");

        // Inyectar estilos encapsulados (sin animación de transición)
        const style = document.createElement("style");
        style.textContent = `
            .vscode-parts-widget {
                background: #444;
                color: #f4f4f4;
                font-family: 'Arial', sans-serif;
                padding: 16px;
                border-radius: 4px;
                border: 1px solid #707070;
                max-width: 700px;
                box-sizing: border-box;
            }

            .vscode-parts-widget .parts-container {
                max-height: 70vh;
                overflow-y: auto;
                padding-right: 4px;
            }

            .vscode-parts-widget .part-row {
                display: flex;
                align-items: center;
                gap: 8px;
                min-height: 30px;
            }

            .vscode-parts-widget .progress-wrapper {
                flex: 1;
                position: relative;
                background: #353535;
                border: 1px solid #585858;
                border-radius: 4px;
                height: 24px;
                overflow: hidden;
                display: flex;
                align-items: center;
                font-size: 12px;
            }

            .vscode-parts-widget .progress-fill {
                height: 100%;
                background: #28a745;
                width: 0%;
                display: flex;
                align-items: center;
                padding-left: 8px;
                box-sizing: border-box;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
                color: #fff;
                transition: width 0.3s ease;
            }

            .vscode-parts-widget .progress-text {
                position: absolute;
                left: 8px;
                top: 0;
                bottom: 0;
                display: flex;
                align-items: center;
                pointer-events: none;
                font-size: 12px;
                opacity: .9;
                overflow: hidden;
                text-overflow: ellipsis;
                padding-right: 6px;
                box-sizing: border-box;
                color: #f4f4f4;
            }

            .vscode-parts-widget select {
                background-color: #444;
                color: #f4f4f4;
                border: 1px solid #707070;
                border-radius: 4px;
                padding: 6px 10px;
                font-size: 13px;
                height: 39px;
                min-width: 110px;
                cursor: pointer;
            }

            .vscode-parts-widget select:hover {
                background-color: #5f5f5f;
            }

            .vscode-parts-widget .label {
                font-weight: bold;
                margin-top: 12px;
                display: block;
                font-size: 16px;
                color: #28a745;
            }

            /* Scrollbar estilo igual al resto */
            .vscode-parts-widget .parts-container::-webkit-scrollbar {
                width: 10px;
            }

            .vscode-parts-widget .parts-container::-webkit-scrollbar-track {
                background: #444;
            }

            .vscode-parts-widget .parts-container::-webkit-scrollbar-thumb {
                background: #585858;
                border-radius: 5px;
            }

            .vscode-parts-widget .parts-container::-webkit-scrollbar-thumb:hover {
                background: #6b6b6b;
            }
            `;

        document.head.appendChild(style);

        /**
         * Referencias a partes internas, cada una con fill, overlayText y select.
         * @type {Array<{fill: HTMLElement, overlayText: HTMLElement, select: HTMLSelectElement}>}
         */
        this.partRefs = [];

        /**
         * Callback que se ejecuta cuando una parte alcanza 100% de progreso.
         * @type {(index: number, selectedOption: string, text: string) => void | null}
         */
        this.onCompleteCallback = null;

        /**
         * Para evitar múltiples llamadas cuando ya está completado.
         * @type {Set<number>}
         */
        this.completedParts = new Set();
    }

    /**
     * Registra un callback que se llama cuando una parte llega al 100%.
     * @param {(index: number, selectedOption: string, text: string) => void} callback
     */
    onComplete(callback) {
        this.onCompleteCallback = callback;
    }

    /**
     * Añade una nueva parte al widget.
     * @param {string} text - Texto descriptivo de la parte.
     * @param {number} percent - Progreso de 0 a 100.
     * @param {Array<string>} options - Opciones para el dropdown (select).
     * @returns {number} Índice de la parte creada (puede usarse en updatePart).
     */
    addPart(text, percent, options = []) {
        const row = document.createElement("div");
        row.className = "part-row";

        const progressWrapper = document.createElement("div");
        progressWrapper.className = "progress-wrapper";

        const fill = document.createElement("div");
        fill.className = "progress-fill";
        fill.style.width = Math.max(0, Math.min(100, percent)) + "%";
        fill.textContent = text;

        const overlayText = document.createElement("div");
        overlayText.className = "progress-text";
        overlayText.textContent = text;

        progressWrapper.appendChild(fill);
        progressWrapper.appendChild(overlayText);

        row.appendChild(progressWrapper);

        /** @type {{fill: HTMLElement, overlayText: HTMLElement, select?: HTMLSelectElement}} */
        const partObj = { fill, overlayText };

        if (Array.isArray(options) && options.length > 0) {
            const select = document.createElement("select");
            options.forEach((opt) => {
                const o = document.createElement("option");
                o.value = opt;
                o.textContent = opt;
                select.appendChild(o);
            });
            row.appendChild(select);
            partObj.select = select;
        }

        this.partsContainer.appendChild(row);
        const index = this.partRefs.length;
        this.partRefs.push(partObj);

        const selectedOption = partObj.select ? partObj.select.value : null;
        if (percent >= 100) {
            this.completedParts.add(index);
            if (this.onCompleteCallback) {
                this.onCompleteCallback(index, selectedOption, text);
            }
        }

        return index;
    }

    /**
     * Actualiza una parte existente.
     * @param {number} index - Índice retornado por addPart.
     * @param {number} [percent] - Nuevo porcentaje (si se omite no se cambia).
     * @param {string} [newText] - Nuevo texto (si se omite no se cambia).
     */
    updatePart(index, percent, newText) {
        const part = this.partRefs[index];
        if (!part) return;
        if (typeof percent === "number") {
            part.fill.style.width = Math.max(0, Math.min(100, percent)) + "%";

            // Sólo disparar onComplete si no se ha disparado antes para esta parte
            if (percent >= 100 && !this.completedParts.has(index)) {
                this.completedParts.add(index);
                if (this.onCompleteCallback) {
                    this.onCompleteCallback(index, part.select.value, newText || part.fill.textContent);
                }
            }
        }
        if (typeof newText === "string") {
            part.fill.textContent = newText;
            part.overlayText.textContent = newText;
        }
    }
}


/* ---------------------------
   Ejemplo de uso (en tu HTML):
------------------------------
import { VscodePartsWidget } from './loading-bars.js';

const container = document.getElementById('miZona');
const widget = new VscodePartsWidget(container);
const id = widget.addPart("Descargando módulo", 30, ["Pausar", "Cancelar"]);

widget.updatePart(id, 60, "Mitad completado");

widget.onComplete((index, selectedOption, text) => {
  console.log(`La parte ${index} llegó al 100%. Opción seleccionada: ${selectedOption}, texto: ${text}`);
});
*/
