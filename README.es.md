# TizuMark

**TizuMark** es un **editor de Markdown** ligero y de código abierto para Windows con vista previa en tiempo real WYSIWYG, navegación por esquema, soporte integrado de KaTeX y Mermaid: una alternativa gratuita a **Typora** construida con Tauri + Rust.

🌐 [简体中文](README.md) | [English](README.en.md) | **Español**

<div align="center">

![TizuMark](icon.png)

</div>

<p align="center">
  <b>⚡Ligero &nbsp;·&nbsp; 🚀Ultra rápido &nbsp;·&nbsp; ✨Minimalista &nbsp;·&nbsp; 🆓<font color="#16a34a">Gratuito y de código abierto</font></b>
  <br>
  <b>Un editor de Markdown limpio, rápido y eficiente</b>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Version-1.3.0-blue" alt="Versión">
  <img src="https://img.shields.io/badge/Windows-7%2B-brightgreen" alt="Windows">
  <img src="https://img.shields.io/badge/macOS-Planificado-lightgrey" alt="macOS">
  <img src="https://img.shields.io/badge/Linux-Planificado-lightgrey" alt="Linux">
  <img src="https://img.shields.io/badge/Tauri-2.x-orange" alt="Tauri">
  <img src="https://img.shields.io/badge/Rust-1.77%2B-black" alt="Rust">
  <img src="https://img.shields.io/badge/Licencia-GPL--3.0-blue" alt="Licencia">
</p>

<p align="center" style="font-size:1.15em"><b>Instalador de ~7MB · &lt;50MB RAM · Doble clic para iniciar</b></p>

<p align="center">
  <img src="demo.gif" alt="Demostración de funciones de TizuMark" width="880">
</p>

---

## ¿Por qué TizuMark?

<p align="center"><b>Abrir. Leer. Editar. Exportar. Sin complicaciones.</b></p>

No faltan editores de Markdown en el mundo. Sin embargo, la mayoría cae en uno de dos extremos: gigantes pesados que consumen cientos de megabytes de memoria, o juguetes demasiado básicos para el trabajo real. TizuMark se sitúa exactamente en el punto ideal.

| Desafío habitual | Modo tradicional | ✨ TizuMark |
|---|---|---|
| 🐢 **Demasiado pesado** | Cientos de MB en RAM, gigabytes de instalación, inicio lento | **Motor en Rust. Instalador de ~7MB, <50MB RAM, arranca en un segundo** |
| 👯 **Vistas divididas incómodas** | Código a un lado, renderizado al otro: deslizar y forzar la vista | **Tres modos (lectura, código, vista previa en vivo), división horizontal/vertical + desplazamiento sincronizado, y WYSIWYG al estilo Typora** |
| 🌀 **Documentos largos** | Desplazamiento infinito, difícil encontrar una sección | **Esquema de títulos generado automáticamente, un clic para saltar a cualquier capítulo** |
| 🧩 **Matemáticas y diagramas** | Instalar LaTeX, cambiar de herramienta, exportar y pegar | **KaTeX y Mermaid integrados: fórmulas y gráficos se generan desde el propio código** |

---

## Características principales

- ⚡ **Extremadamente rápido y liviano**: Construido sobre **Rust + Tauri v2** (WebView nativo), instalador de ~**7MB**, consumo de **<50MB** de RAM, inicio en menos de un segundo (hasta un 80% menos memoria que aplicaciones basadas en Electron).
- 👁️ **Vista previa en tiempo real (WYSIWYG)**: Escribe directamente sobre el texto ya formateado, como en Typora: el contenido permanece renderizado y solo el bloque bajo el cursor muestra su código fuente. Edita celdas de tabla in situ, marca casillas de tareas y visualiza el resaltado de sintaxis en bloques de código: el estado de edición coincide píxel a píxel con el renderizado.
- 🪟 **División horizontal / vertical**: En el modo de código, cambia la orientación con un clic (doble clic en el separador o botón). La proporción se arrastra libremente y se recuerda; cada panel puede plegarse en un asa semicircular anclada al borde para centrarte solo en el código o solo en el resultado.
- 🧠 **Vista inteligente según el tipo de archivo**: Markdown divide automáticamente edición y vista previa; texto plano y código abren en editor puro; imágenes abren en vista de solo lectura.
- 🧭 **Esquema de navegación inteligente**: Analiza la jerarquía de títulos (H1–H6), permitiendo navegar con un solo clic.
- 📐 **Matemáticas KaTeX integradas**: Fórmulas en línea y en bloque, matrices, sistemas de ecuaciones; compatible con `$…$` / `$$…$$` y los delimitadores LaTeX `\(…\)` / `\[…\]`. Escribe `\` para ver 983 autocompletados de comandos, con fracciones, raíces y letras griegas primero y Tab para saltar entre marcadores.
- 📊 **Diagramas Mermaid nativos**: Diagramas de flujo, diagramas de secuencia, gráficos de estado y Gantt generados a partir de bloques de texto, con motor de diseño automático ELK.
- 🗂️ **Gestión de carpetas y proyectos**: Abre cualquier directorio con `Archivo → Abrir carpeta`; navega por el árbol de archivos con monitoreo automático de cambios en disco. Los archivos de imagen y `.md` del árbol pueden arrastrarse directamente al editor para insertar una referencia de imagen o un enlace entre documentos en el punto exacto.
- 🖼️ **Gestión avanzada de imágenes**: Pega imágenes directamente desde el portapapeles con deduplicación por hash MD5 y selector de almacenamiento (carpeta `assets/` o Base64 incrustado).
- 📑 **Edición multipestaña y restauración de sesión**: Múltiples pestañas con arrastrar para reordenar, renombrar con clic derecho, advertencia de cambios sin guardar (con una insignia destacada de «Sin guardar» en la barra superior) y restauración completa al reiniciar; la aplicación vuelve a abrirse en la última vista usada y el botón de cambio de vista muestra siempre el modo actual.
- 🗔 **Multiventana**: Arrastra una pestaña fuera de la ventana para separarla en un editor independiente, o usa el clic derecho «Abrir en nueva ventana / Mover a nueva ventana» (Ctrl+arrastrar para mover); el cierre y la salida se coordinan entre ventanas y la sesión se restaura con normalidad.
- 🎨 **Personalización completa**: Modos claro y oscuro, 5 esquemas de color elegantes (Predeterminado, Atardecer, Bosque, Nord, Crepúsculo), fuentes personalizadas y ajuste fino de márgenes y tamaños.
- ⌨️ **Atajos de teclado personalizables**: Esquemas integrados listos para usar (Predeterminado, VSCode, Typora, Sublime Text) o configuración personalizada tecla por tecla.
- 📤 **Exportación versátil**: Exporta a HTML independiente con estilos completos, imagen PNG en alta definición, PDF (exportación directa con alternativa de impresión) y documentos nativos de Microsoft Word (.docx).
- 💾 **Sesiones por carpeta**: Cada carpeta recuerda sus propias pestañas y el estado de la barra lateral al reiniciar.
- 🛡️ **Sin sobrescribir al crear**: Los archivos nuevos con un nombre existente se renombran automáticamente y un error de escritura nunca pierde tus cambios.
- 🌐 **Internacionalización completa**: Soporte nativo para **Español**, **English** y **简体中文**.

---

## Guía de instalación y desarrollo

### Descargas
Visita la sección de [Releases en GitHub](https://github.com/tizuio/TizuMark-Markdown-Editor/releases) para obtener el instalador oficial o ejecutable portátil para Windows.

### Ejecución en modo desarrollo

1. **Requisitos previos**:
   - [Node.js](https://nodejs.org/) (versión 18+)
   - [Rust](https://www.rust-lang.org/) (versión 1.77+)
   - Dependencias de Tauri para tu sistema operativo

2. **Instalación y ejecución**:
   ```bash
   # Instalar dependencias del proyecto
   npm install

   # Ejecutar en modo desarrollo con recarga en vivo
   npm run dev

   # Ejecutar suite de pruebas
   npm test

   # Comprobaciones de calidad y arquitectura
   npm run check
   ```

---

## Licencia

Este proyecto está bajo la licencia **GPL v3 (GNU General Public License v3.0)**. Consulta el archivo [LICENSE](LICENSE) para más detalles.
