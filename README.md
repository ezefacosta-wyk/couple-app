# 👫 Couple Memory

Web + bot de Telegram para organizar la casa en pareja: **calendario compartido**, **tareas**, **recordatorios** y **listas de compras** (mes que viene, este mes, urgente del día y cosas que se están terminando).

## Cómo está armado

```
  📱 Web (GitHub Pages, PWA)  ──lee/escribe──▶  🔥 Firestore  ◀──lee/escribe──  🖥️ PC (Python)
     login con Firebase Auth                     (los datos)                      bot de Telegram
                                                                                  avisos programados
                                                                                  avisos de lo que hacen en la web
```

- **La web** es estática: está en GitHub Pages y habla directo con Firestore. Funciona desde cualquier lado, **aunque la PC esté apagada**, y se instala como app en Android y iPhone.
  Mantiene los datos en vivo en memoria (`web/live-store.js`, escuchas de Firestore): abre al instante con lo que quedó guardado en el teléfono, se actualiza sola cuando llegan cambios, y lo que cargás aparece en pantalla sin esperar al servidor (se confirma en segundo plano). Solo lo viejo —meses anteriores al pasado, tareas ya hechas— se consulta al servidor cuando lo pedís.
- **La PC** corre solo el bot de Telegram, los avisos (recordatorios, resumen diario, inicio de mes) y un puente que escucha Firestore: cuando alguien pide una compra urgente o asigna una tarea desde la web, la PC manda el mensaje por Telegram. Si estaba apagada, lo manda al volver (si no pasaron más de 12 h).

```
couple-memory/
├── app/                 # PC: bot + avisos
│   ├── main.py          # arranque
│   ├── bot.py           # comandos de Telegram
│   ├── scheduler.py     # avisos, resumen diario, inicio de mes
│   ├── webbridge.py     # publica la config y escucha los avisos que deja la web
│   ├── repo.py · activity.py · holidays.py   # lógica de datos
│   ├── store.py         # Firestore (y una versión en memoria para los tests)
│   └── dateparse.py · fmt.py · notifier.py · config.py · backup.py
├── web/                 # se publica en GitHub Pages
│   ├── index.html · app.js · styles.css · sw.js · manifest.webmanifest
│   ├── data.js          # la lógica que antes era la API, ahora contra Firestore
│   ├── firebase.js      # login y conexión
│   └── firebase-config.js   # ← completar con los datos de tu proyecto
├── firestore.rules      # reglas de seguridad (pegar en la consola)
├── .github/workflows/pages.yml   # publica web/ en cada push
├── tests/               # pytest (Python) + tests/web/test_data.mjs (Node)
└── run.sh · backup.sh · couple-memory.service · .env.example
```

## Puesta en marcha

### 1. Proyecto de Firebase (consola web, una sola vez)

En https://console.firebase.google.com:

1. **Crear proyecto** (por ejemplo `couple-memory`). Analytics no hace falta.
2. **Firestore Database → Crear base de datos** → modo producción → ubicación `southamerica-east1` (São Paulo).
3. **Firestore → Reglas**: pegá el contenido de `firestore.rules` y tocá **Publicar**.
4. **Authentication → Comenzar → Correo electrónico/contraseña → Habilitar.**
5. **Authentication → Usuarios → Agregar usuario**: creá uno para vos y otro para tu pareja (email + contraseña). Después cada uno puede cambiarla con "Olvidé mi contraseña" en la web.
6. **Authentication → Configuración → Acciones del usuario**: destildá **Habilitar creación (registro)**, para que nadie más pueda crearse una cuenta.
7. **Authentication → Configuración → Dominios autorizados → Agregar dominio**: `TUUSUARIO.github.io`.
8. **⚙️ Configuración del proyecto → General → Tus apps → `</>` (Web)**: registrá una app (sin Hosting). Copiá el objeto `firebaseConfig` en `web/firebase-config.js`.
9. **⚙️ Configuración del proyecto → Cuentas de servicio → Generar nueva clave privada**: guardá el JSON en la carpeta del proyecto como `firebase-key.json`. **Es la llave maestra de la base: no la subas a GitHub** (ya está en `.gitignore`).

### 2. La PC (bot + avisos)

```bash
cd ~/Escritorio/DEV/couple-app/couple-memory
cp .env.example .env
nano .env        # FIREBASE_CREDENTIALS, MEMBER_A_EMAIL, MEMBER_B_EMAIL, nombres, TELEGRAM_TOKEN
./run.sh         # crea .venv, instala dependencias y arranca
```

Al arrancar, la PC publica en Firestore quién puede entrar (los dos emails del `.env`). **Hasta que no corra una vez, la web dice "Falta la configuración".** Si cambiás un email o un nombre, reiniciá el bot.

**Bot de Telegram:**
1. En Telegram hablale a **@BotFather** → `/newbot` → copiá el token a `TELEGRAM_TOKEN`.
2. Arrancá y mandale `/start` al bot desde cada celular. Como todavía no están autorizados, el bot responde **con el ID de cada uno**.
3. Poné esos IDs en `MEMBER_A_TELEGRAM_ID` y `MEMBER_B_TELEGRAM_ID` y reiniciá.

**Como servicio (arranca solo al prender la PC):**
```bash
./install-service.sh          # cierra un ./run.sh abierto, instala y arranca el servicio, activa linger
journalctl --user -u couple-memory -f      # logs
systemctl --user restart couple-memory     # reiniciar (por ejemplo después de un git pull)
```
Una vez instalado, no lo arranques también con `./run.sh`: el programa no deja correr dos instancias a la vez (dos bots con el mismo token se pisan en Telegram).
Si la PC arranca sin red, el bot reintenta solo hasta conectar. Mientras el bot y los avisos andan bien, se actualiza `data/heartbeat` cada minuto.

**ProcMon:** vigilá la unidad `couple-memory.service` con `scope = "user"` y el latido:
```toml
heartbeat_file = "~/Escritorio/DEV/couple-app/couple-memory/data/heartbeat"
heartbeat_max_age = 600
```

### 3. La web en GitHub Pages

El código está en https://github.com/ezefacosta-wyk/couple-app. Pages está en **Deploy from a branch (main, raíz)**: cada push a `main` se publica solo en uno o dos minutos (pestaña **Actions** → "pages build and deployment").

- La app queda en **https://ezefacosta-wyk.github.io/couple-app/** (el `index.html` de la raíz redirige a `web/`). Poné esa URL en `WEB_URL` del `.env` para que el bot la muestre en `/start`.
- `web/firebase-config.js` solo exporta los datos del proyecto: si los volvés a copiar de la consola, no pegues el `import … from "firebase/app"`.
- Antes de cada push revisá con `git status` que **no** aparezcan `.env` ni `firebase-key.json` (están en `.gitignore`, pero conviene mirar).

### 4. Instalar como app

- **Android (Chrome):** abrí la URL → en Inicio aparece la tarjeta **Instalar**, o menú ⋮ → *Instalar app*.
- **iPhone (Safari):** abrí la URL → **Compartir** → *Agregar a inicio*. Se abre a pantalla completa, con su ícono.

Cada uno entra con **su** email y contraseña. La sesión queda guardada en el teléfono.

## Comandos del bot

| Comando | Qué hace | Ejemplo |
|---|---|---|
| `/hoy` | Eventos de hoy, tareas vencidas, urgentes y recordatorios | |
| `/semana` | Próximos 7 días | |
| `/evento` | Agenda un evento | `/evento viernes 21:00 Cena con Juli !2h` |
| `/mes` | Lista los eventos del mes · con día, carga en el mes actual | `/mes 15 20:00 Turno dentista` |
| `/mes prox` | Eventos del mes que viene (incluye fijos) | |
| `/fijo` | Evento que se repite todos los meses | `/fijo 10 Pagar alquiler !1d` |
| `/fijos` | Ver/borrar fijos | |
| `/feriados` | Próximos feriados y días no laborables | |
| `/novedades` | Qué cambió desde la última vez que preguntaste (web y bot) | |
| `/tarea` | Crea o asigna una tarea (avisa a quien se la asignás) | `/tarea @sofi mañana 18:00 llamar al plomero` |
| `/tareas` | Pendientes con botón ✅ · `/tareas mias` | |
| `/recordar` | Recordatorio (por defecto para vos) | `/recordar en 30m apagar el horno` · `/recordar 18:30 @ambos salir` |
| `/compra` | Agrega a la lista del **mes que viene** | `/compra yerba x2, aceite, detergente` |
| `/lista` | Lista del mes que viene con botones para tildar · `/lista actual` = este mes | |
| `/urgente` | Compra **para hoy**; le avisa a tu pareja con la lista | `/urgente pilas AA x4, pan` |
| `/falta` | Algo se está terminando en casa | `/falta shampoo` |
| `/faltantes` | Ver faltantes y pasarlos a "→ mes" o "→ hoy" | |

**Cómo escribir fechas** (van al principio): `hoy`, `mañana`, `pasado mañana`, `viernes`, `el 15`, `20/12`, `20/12/2027`, `21:00`, `21hs`, `a las 9`, `en 2h`, `en 1h30m`, `30m`.
**Extras** en cualquier parte: `@nombre` / `@ambos` para asignar · `!30m` `!2h` `!1d` aviso antes · `!no` sin aviso.

## Avisos automáticos (los manda la PC)

- **Recordatorios de eventos** según el aviso elegido (por defecto 1 h antes si tiene hora; 9:00 del día si es todo el día).
- **Tareas con fecha**: aviso ese día a la hora indicada (o 9:00).
- **Resumen diario** (`DIGEST_TIME`, 8:30): lo de hoy, tareas atrasadas y urgentes. Solo se manda si hay algo.
- **Día 1 del mes** (`MONTH_START_TIME`): "¡Arrancó enero!" con los eventos del mes; se generan los eventos fijos.
- **Día 25** (`NEXT_LIST_REMINDER_DAY`): recordatorio para completar la lista de compras del mes siguiente.
- **Lo que hacen en la web**: compra urgente, algo que se termina, tarea asignada o completada, evento nuevo → mensaje a la pareja.

Si la PC estuvo apagada, al volver manda los avisos vencidos. **Mientras está apagada, la web funciona igual**, pero no salen mensajes de Telegram, y los eventos fijos del mes se ven "en cursiva" hasta que la PC los genera.

## Novedades, animaciones y listas

- **Al entrar a la web** aparece "Mientras no estabas" con todo lo que cambió desde tu última visita (incluido lo cargado por Telegram). Con la web abierta, lo que hace tu pareja aparece en vivo.
- **Campana / Novedades**: historial completo. En Telegram, `/novedades`.
- Deslizá una fila: ← borrar, → completar / pasar a urgente / pasar a la lista del mes. Al borrar hay 5 segundos para **Deshacer**.
- **Listas**: *Mes que viene* (la compra grande, pasa a "Este mes" sola cuando arranca el mes), *Este mes*, *Urgente hoy* (avisa a la pareja) y *Se está terminando*.
- **Feriados** de Argentina desde [ArgentinaDatos](https://argentinadatos.com/) (con Nager.Date de respaldo): los descarga la PC una vez por día. El botón **↻ Sincronizar** de la web le pide a la PC que los actualice. Para otro país: `HOLIDAYS_SOURCE=nager` y `HOLIDAYS_COUNTRY=UY`; para desactivarlo, `HOLIDAYS_SOURCE=off`.

## Costos

El plan gratuito de Firebase (Spark) alcanza de sobra para dos personas: 50.000 lecturas y 20.000 escrituras por día. La PC hace unas 5.000 lecturas diarias (revisa los avisos una vez por minuto) y la web consulta novedades cada 8 segundos **solo mientras está abierta en pantalla**.

## Mantenimiento

```bash
./backup.sh            # copia de Firestore a backups/*.json (guarda las últimas 30)
.venv/bin/pip install pytest && .venv/bin/python -m pytest -q     # tests de Python (+ los de la web si hay Node)
node tests/web/test_data.mjs && LIVE=1 node tests/web/test_data.mjs && node tests/web/test_live.mjs   # tests de la web
```
Para respaldar todos los días: `crontab -e` → `0 4 * * * ~/Escritorio/DEV/couple-app/couple-memory/backup.sh`
