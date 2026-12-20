# dsh-terminal-plugin bash profile — cmder bash 体验复刻（不依赖 cmder 安装目录）
# 由宿主以 `bash --noprofile --rcfile <本文件> -i` 启动。

# 补齐 login 环境设置（MSYSTEM、PATH 等）；失败不影响继续。
source /etc/profile 2>/dev/null || true

# ---- HOME 兜底 ----
if [ -z "$HOME" ]; then
  _dsh_up="${USERPROFILE:-}"
  if [ -n "$_dsh_up" ] && command -v cygpath >/dev/null 2>&1; then
    HOME=$(cygpath -u "$_dsh_up" 2>/dev/null) || HOME=''
  fi
  if [ -z "$HOME" ] && [ -n "$_dsh_up" ]; then
    # 手写 msys 转换：C:\Users\foo -> /c/Users/foo（反斜杠归一 → 盘符小写化）
    HOME=$(printf '%s' "$_dsh_up" | sed -e 's|\\|/|g' -e 's|^\([A-Za-z]\):|/\L\1|' 2>/dev/null)
    case "$HOME" in /?/*) ;; *) HOME='' ;; esac
  fi
  if [ -n "$HOME" ]; then
    export HOME
    cd "$HOME" 2>/dev/null || true
  fi
fi

# ---- PATH：$HOME/bin 优先 ----
if [ -n "$HOME" ]; then
  mkdir -p "$HOME/bin" 2>/dev/null || true
  case ":$PATH:" in
    *":$HOME/bin:"*) ;;
    *) export PATH="$HOME/bin:$PATH" ;;
  esac
fi

# ---- winpty 包装（xterm 下交互式 node/python 等需要）----
if command -v winpty >/dev/null 2>&1; then
  for _dsh_cmd in node python ipython php psql; do
    if command -v "$_dsh_cmd" >/dev/null 2>&1; then
      if ! type "${_dsh_cmd}_wrapped" >/dev/null 2>&1; then
        eval "${_dsh_cmd}() { winpty ${_dsh_cmd}.exe \"\$@\"; }"
      fi
    fi
  done
  unset _dsh_cmd
fi

# ---- 别名（cmder 默认 + 常用补充）----
alias ls='ls -F --color=auto --show-control-chars'
alias ll='ls -l'
alias e.='explorer .'
alias gl='git log --oneline --all --graph --decorate'
alias vi='vim'
alias gs='git status -sb'
alias gd='git diff'
alias ga='git add'
alias ..='cd ..'
alias ...='cd ../..'

# ---- git 补全与 __git_ps1 ----
if [ -f /etc/profile.d/git-prompt.sh ]; then
  . /etc/profile.d/git-prompt.sh
fi

# ---- history ----
HISTSIZE=10000
HISTFILESIZE=10000
HISTCONTROL=ignoreboth:erasedups
HISTFILE="$HOME/.bash_history"
shopt -s histappend

# ---- λ 提示符（cmder 风格）----
PS1='\[\033]0;$MSYSTEM:${PWD//[^[:ascii:]]/?}\007\]'\
'\[\033[32m\]\u@\h '\
'\[\033[33m\]\w'\
'\[\033[36m\]`__git_ps1`'\
'\[\033[0m\]'\
'\nλ '
