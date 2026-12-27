#!/bin/sh
# Veena CLI installer for Linux and macOS (tar.gz package).
# Usage: sh install.sh
# Env: VEENA_INSTALL_DIR (default ~/.local/share/veena-cli)
#      VEENA_BIN_DIR     (default ~/.local/bin)
set -eu

here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
install_dir=${VEENA_INSTALL_DIR:-$HOME/.local/share/veena-cli}
bin_dir=${VEENA_BIN_DIR:-$HOME/.local/bin}

if [ ! -f "$here/veena.js" ] || [ ! -f "$here/node" ]; then
  echo "Veena CLI package files are missing next to install.sh." >&2
  exit 1
fi

mkdir -p "$install_dir" "$bin_dir"
for item in veena.js tui.js shared.js local-server.js package.json veena server extension web; do
  if [ -e "$here/$item" ]; then
    rm -rf "$install_dir/$item"
    cp -R "$here/$item" "$install_dir/$item"
  fi
done
rm -f "$install_dir/node"
cp "$here/node" "$install_dir/node"
chmod +x "$install_dir/node" "$install_dir/veena" "$install_dir/veena.js" 2>/dev/null || true

cat > "$install_dir/uninstall.sh" <<EOF
#!/bin/sh
# Removes Veena CLI. Your library in ~/.veena/data is kept.
set -eu
bin_dir="\${VEENA_BIN_DIR:-$bin_dir}"
install_dir="\${VEENA_INSTALL_DIR:-$install_dir}"
rm -f "\$bin_dir/veena"
rm -rf "\$install_dir"
echo "Veena CLI was removed from \$install_dir."
echo "Your library in ~/.veena/data is kept."
EOF
chmod +x "$install_dir/uninstall.sh"

cat > "$bin_dir/veena" <<EOF
#!/bin/sh
exec "$install_dir/node" "$install_dir/veena.js" "\$@"
EOF
chmod +x "$bin_dir/veena"

# Add the bin folder to PATH when needed.
case ":${PATH:-}:" in
  *":$bin_dir:"*) ;;
  *)
    shell_name=$(basename "${SHELL:-sh}")
    case "$shell_name" in
      zsh) rc="$HOME/.zshrc"; line="export PATH=\"$bin_dir:\$PATH\"" ;;
      fish) rc="$HOME/.config/fish/config.fish"; line="fish_add_path \"$bin_dir\"" ;;
      bash) rc="$HOME/.bashrc"; line="export PATH=\"$bin_dir:\$PATH\"" ;;
      *) rc="$HOME/.profile"; line="export PATH=\"$bin_dir:\$PATH\"" ;;
    esac
    rc_dir=$(dirname "$rc")
    if [ -d "$rc_dir" ] || [ "$rc_dir" = "$HOME" ]; then
      if [ -f "$rc" ] && grep -F "$bin_dir" "$rc" >/dev/null 2>&1; then
        :
      else
        printf '\n# Veena CLI\n%s\n' "$line" >> "$rc" 2>/dev/null || true
        echo "Added $bin_dir to PATH in $rc."
      fi
    else
      echo "Add $bin_dir to your PATH, for example: $line"
    fi
    ;;
esac

echo "Veena CLI is installed in $install_dir"
echo "Open a new terminal and type: veena"
echo "To remove it, run: $install_dir/uninstall.sh"
