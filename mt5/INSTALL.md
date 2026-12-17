# Instalar MetaTrader 5 en Ubuntu (Wine) con el experto OpenTerminalSignals

Cada instalación de MT5 vive en su propio prefijo de Wine (`~/.mt5`, `~/.mt5-2`, …),
así se pueden usar varias en paralelo, cada una con su cuenta.

## 1. Wine (una sola vez)

```bash
sudo dpkg --add-architecture i386
sudo mkdir -pm755 /etc/apt/keyrings
sudo wget -O /etc/apt/keyrings/winehq-archive.key https://dl.winehq.org/wine-builds/winehq.key
sudo wget -NP /etc/apt/sources.list.d/ https://dl.winehq.org/wine-builds/ubuntu/dists/$(lsb_release -cs)/winehq-$(lsb_release -cs).sources
sudo apt update
sudo apt install --install-recommends winehq-staging
sudo apt install xdotool wmctrl      # para separar los iconos en la barra (paso 6)
wine --version                        # probado con wine-11.11 (Staging)
```

## 2. Instalador de MT5

```bash
mkdir -p ~/Descargas/mt5 && cd ~/Descargas/mt5
wget https://download.mql5.com/cdn/web/metaquotes.software.corp/mt5/mt5setup.exe
```

## 3. Instalar MT5 en su propio prefijo

```bash
# Instalación 1
WINEPREFIX=~/.mt5 wineboot -u
WINEPREFIX=~/.mt5 wine mt5setup.exe /auto

# Instalación 2 (u otra, cambiando el nombre de la carpeta)
WINEPREFIX=~/.mt5-2 wineboot -u
WINEPREFIX=~/.mt5-2 wine mt5setup.exe /auto
```

- Si Wine pide instalar Mono o Gecko, aceptar.
- MT5 queda en `<prefijo>/drive_c/Program Files/MetaTrader 5/`.
- Cada instalación nueva sobrescribe los accesos directos del menú de la anterior;
  por eso en el paso 6 se crean lanzadores propios numerados.

## 4. Primer inicio y cuenta

```bash
cd ~/.mt5/drive_c/Program\ Files/MetaTrader\ 5
WINEPREFIX=~/.mt5 wine terminal64.exe
```

1. Archivo → Abrir una cuenta → buscar el bróker (p. ej. Weltrade) e ingresar con la cuenta.
2. Activar el botón **Trading algorítmico** de la barra superior.
3. Herramientas → Opciones → Asesores Expertos → marcar **Permitir trading algorítmico**.

## 5. Instalar el experto

Desde la raíz del repo, para cada prefijo (`~/.mt5`, `~/.mt5-2`, …):

```bash
P=~/.mt5
D="$P/drive_c/Program Files/MetaTrader 5"
cp mt5/OpenTerminalSignals.mq5 "$D/MQL5/Experts/"
(cd "$D" && WINEPREFIX=$P wine MetaEditor64.exe /compile:"MQL5\\Experts\\OpenTerminalSignals.mq5" /log:"C:\\ot_compile.log")
iconv -f UTF-16LE -t UTF-8 "$P/drive_c/ot_compile.log" | grep Result   # debe decir 0 errors, 0 warnings
```

- En MT5: Navegador → Asesores Expertos → clic derecho → **Actualizar**, y arrastrar
  **OpenTerminalSignals** a cada gráfico.
- Al recompilar con MT5 abierto, cerrar y volver a abrir el terminal: bajo Wine no
  recarga el experto solo.

## 6. Un icono por instalación en la barra de Ubuntu

Todas las ventanas de MT5 bajo Wine tienen la clase `terminal64.exe`, y la barra las
agrupa en un solo icono. Renombrar el `.exe` no sirve (MT5 se cierra), así que un
lanzador cambia la clase de las ventanas.

`~/.local/bin/mt5-1` (para otra instalación, cambiar el prefijo y `mt5-1`):

```bash
#!/bin/bash
# Abre MT5 y renombra la clase de sus ventanas a "mt5-1".
PFX="$HOME/.mt5"
CLS="mt5-1"
export WINEPREFIX="$PFX"
cd "$PFX/drive_c/Program Files/MetaTrader 5" || exit 1
wine terminal64.exe "$@" &
WPID=$!
mine() { tr '\0' '\n' < /proc/$1/environ 2>/dev/null | grep -qx "WINEPREFIX=$PFX"; }
while true; do
  for w in $(xdotool search --class terminal64.exe 2>/dev/null); do
    p=$(xdotool getwindowpid "$w" 2>/dev/null) || continue
    mine "$p" && xdotool set_window --class "$CLS" --classname "$CLS" "$w"
  done
  kill -0 $WPID 2>/dev/null || break
  sleep 2
done
wait $WPID
```

```bash
chmod +x ~/.local/bin/mt5-1
```

`~/.local/share/applications/mt5-1.desktop` (cambiar `TU_USUARIO`):

```ini
[Desktop Entry]
Type=Application
Name=MetaTrader 5 (1)
Exec=/home/TU_USUARIO/.local/bin/mt5-1
Icon=D0A6_terminal.0
StartupWMClass=mt5-1
Terminal=false
Categories=Finance;
```

Abrirlo desde el menú de aplicaciones y elegir **Fijar en la barra**. Si no aparece,
cerrar sesión y volver a entrar.

## 7. Uso diario

- Abrir cada MT5 **solo desde su icono**; abierto desde el `.exe` se vuelve a agrupar.
- Cada gráfico guarda su estado de OPERACIÓN, lote, TIPO B y MODO MEDIA.
- Registros (UTF-16, leer con `iconv -f UTF-16LE -t UTF-8 <archivo>`):
  - Experto: `MQL5/logs/AAAAMMDD.log`
  - Terminal y operaciones: `logs/AAAAMMDD.log`
