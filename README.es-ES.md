<p align="center">
  <img src="https://raw.githubusercontent.com/zwrong/pi-discuss-mode/main/assets/logo.png" alt="" width="94">
</p>


<h1 align="center">pi-discuss-mode — Seguridad sin la planificación</h1>

<p align="center">
  <strong>Español</strong> · <a href="README.md">English</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/version-1.0.0-6C5CE7?style=flat-square">
  <img src="https://img.shields.io/badge/tests-16%20passed-2ea44f?style=flat-square">
  <img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square">
</p>

<p align="center">
  <strong>Un modo de discusión de solo lectura para revisión de código, análisis de arquitectura y exploración segura.<br>
  Actívalo — las ediciones están bloqueadas, bash está restringido y tu código permanece intacto.</strong>
</p>

---

## Mira la Demo

Si quieres la forma más rápida de entender `pi-discuss-mode`, comienza con esta breve demo.

https://github.com/user-attachments/assets/0a8cdc37-6413-4d6e-88ec-e0adec7fc036

## 💡 ¿Por qué pi-discuss-mode?

Uso el **plan mode** de Claude Code con mucha frecuencia. No porque necesite hacer planes — sino porque me da **seguridad**. No escribirá archivos, no editará código, no borrará nada con `rm -rf` y no hará `git push` sin preguntar. Puedo simplemente hablar con la IA y saber que nada malo sucederá.

Pero el plan mode viene con un flujo de trabajo que no siempre quiero. No necesito un plan — solo quiero **discutir**. Explorar una base de código, hacer preguntas de arquitectura, revisar un PR, pensar en voz alta. Sin sobrecarga de planificación, sin "este es mi plan".

De ahí nace el **discuss mode**.

| Plan mode | Discuss mode |
|---|---|
| Quiero proponer cambios | Quiero hablar sobre el código |
| Necesito un plan estructurado | Solo quiero explorar |
| Los cambios seguirán | Nada cambiará |

Discuss mode es la **seguridad del plan mode sin la planificación**. Un solo interruptor, la misma protección.

Un agradecimiento especial al equipo de Pi por el [ejemplo de plan-mode](https://github.com/earendil-works/pi/tree/main/packages/coding-agent/examples/extensions/plan-mode), sobre el cual se construye esta extensión. La lista de permitidos y la lista de bloqueados de bash se reutilizan directamente del plan mode para que discuss mode mantenga el mismo límite de permisos mientras elimina el flujo de trabajo de planificación.

## 🎯 Empieza Aquí

| Si quieres... | Empieza aquí |
|---|---|
| **Usar discuss mode ahora mismo** | [Inicio Rápido ↓](#-inicio-rápido) |
| **Entender el modelo de seguridad** | [Política de Comandos Seguros ↓](#-política-de-comandos-seguros) |
| **Ver cómo funciona internamente** | [Arquitectura ↓](#-arquitectura) |
| **Ejecutar pruebas / contribuir** | [Desarrollo ↓](#-desarrollo) |

## 🚀 Inicio Rápido

### Instalar

```bash
pi install npm:pi-discuss-mode
```

### Usar

| Método | Acción |
|---|---|
| **Comando** | Escribe `/discuss` en el chat |
| **Atajo** | Presiona `Ctrl+Alt+D` |
| **Bandera** | Inicia Pi con `--discuss` |
| **Ajustes** | Escribe `/discuss settings` |
| **Herramientas por sesión** | Escribe `/discuss tools` |

### Qué sucede

Una vez que discuss mode está activo:

<p align="center">
  <img src="https://raw.githubusercontent.com/zwrong/pi-discuss-mode/main/assets/discuss-mode-on.png" width="80%">
  <br>
  <em>Pi iniciado con discuss mode ACTIVADO — la barra de estado muestra <code>discuss active</code> y el widget «Discuss mode» aparece sobre el editor</em>
</p>

- ✅ **Leer** archivos libremente
- ✅ **Bash** solo comandos seguros (`cat`, `grep`, `ls`, `git status`, `curl`, etc.)
- ❌ **Editar / Escribir** herramientas — bloqueadas con un mensaje de error claro
- ❌ **Bash destructivo** (`rm`, `sudo`, `npm install`, `git push`, etc.) — bloqueado
- 💬 **Barra de estado** muestra `discuss active`, con un widget **Discuss mode** sobre el editor
- 🔄 Alterna de nuevo para restaurar el acceso completo

## 🧰 Configuración de Herramientas Permitidas

Discuss mode limita las herramientas a una lista permitida. Por defecto solo se permiten las integradas seguras: `read`, `bash` (solo comandos de lectura), `grep`, `find` y `ls`. `edit`, `write` y `update_plan` siempre están bloqueadas.

- **Valor global** — `~/.config/pi/agent/pi-discuss-mode.json`:

```json
{
  "defaultDiscussTools": ["read", "bash", "grep", "find", "ls", "web_search", "web_fetch"]
}
```

Omite `defaultDiscussTools` para usar las integradas seguras automáticas; un `[]` explícito niega toda herramienta opcional. Las claves desconocidas se conservan. Un archivo inválido se reporta y nunca se sobrescribe.

- **Interfaz de ajustes** — `/discuss settings` abre el menú (Herramientas permitidas → selección múltiple, con acción de reinicio). Los cambios se aplican al iniciar la siguiente sesión de discuss.
- **Anulación por sesión** — `/discuss tools` elige herramientas antes de iniciar discuss mode; la selección se guarda en la sesión y tiene prioridad sobre `defaultDiscussTools` al reanudar. Mientras discuss mode está activo la política queda bloqueada; sal primero para cambiarla.

## 🏗️ Arquitectura

Discuss Mode usa un **diseño de seguridad de dos capas**:

```
┌─────────────────────────────────────────────────┐
│  Capa 1: before_agent_start (solo al cambiar)  │
│ ┌─────────────────────────────────────────────┐ │
│ │ Inyecta [DISCUSS MODE] / [DISC MODE ENDED]  │ │
│ │ como mensaje en la siguiente solicitud      │ │
│ │ del agente                                  │ │
│ └─────────────────────────────────────────────┘ │
├─────────────────────────────────────────────────┤
│  Capa 2: interceptador de tool_call (siempre   │
│          activo)                                │
│ ┌─────────────────────────────────────────────┐ │
│ │  ¿Edit/Write?  -->  Bloquear                │ │
│ │  ¿Bash?        -->  verificación             │ │
│ │                 │   isSafeCommand()          │ │
│ │                 ├─ Seguro      --> Permitir  │ │
│ │                 └─ Destructivo --> Bloquear  │ │
│ └─────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────┘
```

**Capa 1** — el hook `before_agent_start` inyecta un mensaje (sin `role`, añadido al final de la conversación) indicándole al LLM que está en modo de discusión. Esto solo se activa al cambiar, por lo que no hay sobrecarga durante el uso normal.

**Capa 2** — el hook `tool_call` actúa como una red de seguridad en tiempo real que siempre está activa. Incluso si el LLM ignora el mensaje inyectado (o se usa un modelo diferente a mitad de la sesión), la llamada a la herramienta se intercepta antes de que se produzca ningún daño.

## 🔒 Política de Comandos Seguros

<p align="center">
  <img src="https://raw.githubusercontent.com/zwrong/pi-discuss-mode/main/assets/discuss-mode-blocked.png" width="80%">
  <br>
  <em>Intentando escribir un archivo — bloqueado con un mensaje de error claro</em>
</p>

### ✅ Permitidos (solo lectura)

```
cat, head, tail, less, more      # Ver archivos
grep, find, rg, fd, awk, sed -n  # Buscar
ls, pwd, tree, stat, file, du, df # Información del sistema de archivos
echo, printf, wc, sort, uniq     # Herramientas de salida y texto
git status/log/diff/show/branch   # Comandos de git de solo lectura
curl, wget -O -                   # Red (solo lectura)
ps, top, htop, free, uptime       # Información del sistema
node --version, python --version  # Verificaciones de versión
```

### ❌ Bloqueados (destructivos)

```
rm, rmdir, mv, cp, mkdir, touch      # Operaciones con archivos
chmod, chown, chgrp, ln, tee, dd     # Operaciones del sistema
npm install/..., yarn add/..., pip install   # Instalación de paquetes
git add/commit/push/pull/merge/reset/checkout # Operaciones de escritura en git
sudo, su                             # Escalada de privilegios
kill, pkill, reboot, shutdown        # Control de procesos y sistema
vim, nano, code, subl                # Editores interactivos
```

### ⚡ Casos Especiales

- **Comandos con tubería** (`echo "rm file"`) — bloqueado si se detecta alguna palabra clave destructiva, incluso en argumentos
- **Espacios iniciales** (`  cat file.txt`) — reconocido correctamente como seguro
- **Entrada vacía** — siempre bloqueada

## 🧭 Limitaciones y Dirección Futura

### Limitación Actual

Discuss mode aún no coincide exactamente con el modelo de permisos del plan mode de Claude Code. Algunos comandos que son seguros en la práctica siguen restringidos, lo que puede dificultar que el agente explore suavemente una base de código durante la discusión.

### Mejoras Posibles

1. **Refinar la lista de permitidos y la lista de bloqueados** — enumerar los comandos dañinos con más cuidado y usar expresiones regulares para coincidir con patrones peligrosos con mayor precisión.
2. **Combinar auto mode con discuss mode** — permitir que discuss mode ejecute comandos exploratorios o pequeños experimentos locales cuando sean seguros, en lugar de bloquear la ejecución por completo.

### Reflexión

Ya sea ask mode, plan mode, auto mode o discuss mode, estos modos son una parte importante de la experiencia del entorno de ejecución. La pregunta clave es cómo diseñar un modo que se pause exactamente donde el usuario puede sentirse preocupado, mientras permite los comandos que el usuario considera seguros.

Con el tiempo, esto debería convertirse en parte de la autoevolución del entorno de ejecución: aprender las preferencias del usuario a través del uso repetido del agente de codificación. El estado final puede ser un único modo adaptativo donde el entorno de ejecución recuerde las preferencias del usuario, mantenga la discusión como discusión sin forzar un plan, y solicite confirmación solo cuando un comando sea verdaderamente sensible.

## 🧪 Desarrollo

```bash
# Instalar dependencias
npm install

# Ejecutar pruebas (16 casos de prueba)
npm test

# Salida de pruebas
✓ cat file.txt should be allowed
✓ grep foo bar.txt should be allowed
✓ rm file.txt should NOT be allowed
✓ npm install foo should NOT be allowed
✓ empty string should NOT be allowed
... (16 total, todos pasan)
```

### Estructura del Proyecto

```
pi-discuss-mode/
├── index.ts          # Punto de entrada de la extensión, lógica de alternancia, hooks
├── utils.ts          # Definiciones de comandos seguros/destructivos, isSafeCommand()
├── package.json
└── test/
    └── utils.test.ts  # 16 casos de vitest
```

## 📝 Licencia

MIT

---

<p align="center">
  <sub>Licencia MIT · Construido para Pi Coding Agent</sub>
</p>
