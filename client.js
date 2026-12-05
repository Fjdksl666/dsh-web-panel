/**
 * dsh-web-panel —— 浏览器半个插件。
 *
 * 目标：在左侧工具栏（全局面板列表）多一个入口，点开就在主区域打开一个网页，
 * 默认是 chat.deepseek.com。名称和网址在「设置 → 网页面板」里改。
 *
 * 网页怎么来的：
 *   DSH 桌面端（Electron）在窗口上开了 webviewTag，主进程只批准「带租约的」
 *   guest。所以流程是——先向 preload 要一份租约，再创建 <webview>，
 *   用 partition 和 `about:blank#<lease>` 标记它，attach 成功后再 `loadURL`
 *   到真正的网址。主进程自己会做隔离：关掉 node、sandbox、权限、下载，
 *   只放行 http(s)，并把站点弹窗转成 onOpenRequested 回调交给我们。
 *
 *   租约是按 workspace 字符串分区的：同名 workspace 的 cookie/存储活在同一个
 *   内存分区里，所以面板切走再切回来（或关掉再点开）登录态还在；
 *   重开 DSH 就没了（分区是内存的，主进程不落盘）。
 *
 * 依赖的公开能力：
 *   window.dshDesktop.browser.acquire(workspace) -> { lease, partition }
 *   window.dshDesktop.browser.onOpenRequested(lease, cb) -> unsubscribe
 *   window.dshDesktop.browser.release(lease)
 *   ctx.slots.inject / ctx.slots.register（sidebar.panellist、main、
 *   settings.section、settings.section.icon）、ctx.locale
 */

window.__ModuleLoader__.load({
  id: 'dsh-web-panel',
  factory(require) {
    'use strict';

    const React = require('react');
    const h = React.createElement;

    /** 左侧面板入口的 id，同时也是 main 插槽的 key。 */
    const PANEL_KEY = 'dsh-web-panel';
    /**
     * 租约的 workspace key。绝对不能跟着版本号改：它决定存储分区，
     * 一改就等于换了分区，登录态立刻丢。
     */
    const LEASE_WORKSPACE = 'dsh-web-panel';
    /** 设置页的 section id（和它的导航图标 id 必须一致）。 */
    const SETTINGS_ID = 'dsh-web-panel';
    /** 名称/网址存在客户端本地，重启 DSH 也还在。 */
    const STORAGE_KEY = 'dsh-web-panel:settings:v1';
    const NS = 'web-panel';
    const DEFAULT_URL = 'https://chat.deepseek.com/';

    const MESSAGES = {
      zh: {
        'panel.defaultLabel': 'DeepSeek 网页',
        'panel.back': '后退',
        'panel.forward': '前进',
        'panel.reload': '刷新',
        'panel.external': '在系统浏览器中打开',
        'panel.starting': '正在打开网页…',
        'panel.unsupported': '内嵌网页只能在 DSH 桌面端使用。',
        'panel.failed': '网页打不开：{message}',
        'panel.failed.network': '网页打不开：检查一下网址，或者网络不通。',
        'panel.failed.start': '内嵌浏览器没能启动，再试一次。',
        'panel.retry': '重试',
        'section.label': '网页面板',
        'settings.open': '名称',
        'settings.open.hint': '左侧工具栏上显示的名字。留空就用默认名字。',
        'settings.url': '网址',
        'settings.url.hint': '面板里打开的网页地址，http:// 或 https:// 开头。',
        'settings.url.invalid': '这个网址打不开：需要以 http:// 或 https:// 开头。',
        'settings.reset': '恢复默认',
        'settings.status': '状态',
        'settings.status.engine': '内嵌浏览器',
        'settings.status.engine.ok': '可用',
        'settings.status.engine.desktopOnly': '仅桌面端可用（当前环境没有它）',
        'settings.status.entry': '入口位置',
        'settings.status.entry.value': '左侧工具栏「{label}」',
        'settings.preview': '左侧会显示：{label}',
      },
      en: {
        'panel.defaultLabel': 'DeepSeek Web',
        'panel.back': 'Back',
        'panel.forward': 'Forward',
        'panel.reload': 'Reload',
        'panel.external': 'Open in system browser',
        'panel.starting': 'Opening the page…',
        'panel.unsupported': 'The embedded page is available in the DSH desktop app only.',
        'panel.failed': 'Could not open the page: {message}',
        'panel.failed.network': 'Could not open the page: check the address, or the network is unreachable.',
        'panel.failed.start': 'The embedded browser could not start; try again.',
        'panel.retry': 'Retry',
        'section.label': 'Web panel',
        'settings.open': 'Name',
        'settings.open.hint': 'The name shown in the left toolbar. Leave it empty for the default.',
        'settings.url': 'Address',
        'settings.url.hint': 'The page opened by the panel; must start with http:// or https://.',
        'settings.url.invalid': 'This address cannot open: it must start with http:// or https://.',
        'settings.reset': 'Restore defaults',
        'settings.status': 'Status',
        'settings.status.engine': 'Embedded browser',
        'settings.status.engine.ok': 'Available',
        'settings.status.engine.desktopOnly': 'Desktop only (missing in this environment)',
        'settings.status.entry': 'Entry',
        'settings.status.entry.value': 'Left toolbar, “{label}”',
        'settings.preview': 'Shown on the left: {label}',
      },
    };

    // ------------------------------------------------------------------ locale

    function guessLocale() {
      const language = typeof navigator === 'object' ? String(navigator.language || '') : '';
      return /^zh/i.test(language) ? 'zh' : 'en';
    }

    function interpolate(template, params) {
      if (params === undefined) return template;
      return String(template).replace(/\{(\w+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match,
      );
    }

    /** 词典没绑定前也能出文案：按浏览器语言猜一次。 */
    function fallbackT(key, params) {
      const dict = MESSAGES[guessLocale()] || MESSAGES.en;
      return interpolate(dict[key] !== undefined ? dict[key] : key, params);
    }

    let t = fallbackT;
    /** 语言切换时让已挂载的界面重新渲染（插槽标签用 thunk，本来就会重读）。 */
    const langListeners = new Set();

    // ----------------------------------------------------------------- 设置存储

    const store = { label: '', url: DEFAULT_URL };
    const storeListeners = new Set();
    let storageWarned = false;

    function loadStore() {
      let raw;
      try {
        raw = window.localStorage.getItem(STORAGE_KEY);
      } catch {
        raw = undefined;
      }
      if (typeof raw !== 'string' || raw.length === 0) return;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      if (parsed === null || typeof parsed !== 'object') return;
      if (typeof parsed.label === 'string') store.label = parsed.label;
      if (typeof parsed.url === 'string' && parsed.url.length > 0) store.url = parsed.url;
    }

    function saveStore() {
      try {
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ label: store.label, url: store.url }));
      } catch (error) {
        if (!storageWarned) {
          storageWarned = true;
          console.error('[dsh-web-panel] could not save settings', error);
        }
      }
    }

    function notifyStore() {
      for (const listener of [...storeListeners]) {
        try {
          listener();
        } catch {
          /* 一个坏订阅不能连累别的 */
        }
      }
    }

    function setStore(patch) {
      let changed = false;
      if (typeof patch.label === 'string' && patch.label !== store.label) {
        store.label = patch.label;
        changed = true;
      }
      if (typeof patch.url === 'string' && patch.url !== store.url) {
        store.url = patch.url;
        changed = true;
      }
      if (!changed) return;
      saveStore();
      notifyStore();
    }

    function storeSnapshot() {
      return { label: store.label, url: store.url };
    }

    // -------------------------------------------------------------------- 工具

    /** 目标地址：空白回默认值，缺协议补 https。 */
    function normalizeUrl(value) {
      const raw = typeof value === 'string' ? value.trim() : '';
      if (raw.length === 0) return DEFAULT_URL;
      if (/^[a-z][a-z0-9+.-]*:/i.test(raw)) return raw;
      return `https://${raw.replace(/^\/+/, '')}`;
    }

    /** 只接受 http(s)；返回规范化后的 href，不可用时返回 undefined。 */
    function validUrl(value) {
      try {
        const url = new URL(normalizeUrl(value));
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
        if (url.username !== '' || url.password !== '') return undefined;
        return url.href;
      } catch {
        return undefined;
      }
    }

    function panelLabel() {
      const custom = typeof store.label === 'string' ? store.label.trim() : '';
      return custom.length > 0 ? custom : t('panel.defaultLabel');
    }

    function bridge() {
      const desktop = globalThis.dshDesktop;
      if (!desktop || desktop.protocolVersion !== 1 || !desktop.browser) return undefined;
      return desktop.browser;
    }

    /** 去掉 UA 里的 Electron 标记：不去掉的话站点会把容器判成异常环境。 */
    function guestUserAgent() {
      const raw = typeof navigator === 'object' ? String(navigator.userAgent || '') : '';
      if (raw.length === 0) return undefined;
      const clean = raw
        .split(/\s+/)
        .filter((token) => token.length > 0 && !/^electron\//i.test(token))
        .join(' ')
        .trim();
      return clean.length > 0 ? clean : undefined;
    }

    function openExternal(url) {
      try {
        window.open(url, '_blank', 'noopener,noreferrer');
      } catch {
        /* 被拦就算了，用户还能自己复制地址 */
      }
    }

    /** 我们自己的租约失败标记：别把英文内部错误拼进中文句子里。 */
    const LEASE_REFUSED = 'dsh-web-panel:lease-refused';

    /** 把失败原因翻成人话；认不出来的就原样带上。 */
    function failureText(raw) {
      const message = typeof raw === 'string' ? raw : String(raw === undefined ? '' : raw);
      if (message === LEASE_REFUSED) return t('panel.failed.start');
      if (
        /ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|CONNECTION_\w+|TIMED_OUT|ADDRESS_UNREACHABLE|BLOCKED_BY_CLIENT)/i.test(
          message,
        )
      ) {
        return t('panel.failed.network');
      }
      return t('panel.failed', { message: message.length > 0 ? message : '—' });
    }

    // ------------------------------------------------------------------ hooks

    function useLangVersion() {
      const [, force] = React.useState(0);
      React.useEffect(() => {
        const bump = () => force((value) => value + 1);
        langListeners.add(bump);
        return () => {
          langListeners.delete(bump);
        };
      }, []);
    }

    function useSettings() {
      const [snapshot, setSnapshot] = React.useState(storeSnapshot);
      React.useEffect(() => {
        const update = () => setSnapshot(storeSnapshot());
        storeListeners.add(update);
        update();
        return () => {
          storeListeners.delete(update);
        };
      }, []);
      return snapshot;
    }

    // -------------------------------------------------------------------- 图

    /** 左侧工具栏图标：宿主给确切的 16/18 px，别自己套盒子。 */
    function PanelGlyph(props) {
      const size = props !== null && typeof props === 'object' && typeof props.size === 'number' ? props.size : 16;
      return h(
        'svg',
        {
          width: size,
          height: size,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': 'true',
          style: { display: 'block', flex: 'none' },
        },
        h('rect', {
          x: 2.6,
          y: 4.6,
          width: 18.8,
          height: 14.8,
          rx: 3.2,
          stroke: 'currentColor',
          strokeWidth: 1.7,
        }),
        h('path', { d: 'M2.8 8.8h18.4', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }),
        h('circle', { cx: 12, cy: 15.2, r: 3.1, stroke: 'currentColor', strokeWidth: 1.5 }),
        h('path', { d: 'M8.9 15.2h6.2', stroke: 'currentColor', strokeWidth: 1.3, strokeLinecap: 'round' }),
      );
    }

    /** 设置页导航图标：和工具栏同一套形状，颜色跟随导航文字。 */
    function SettingsGlyph(props) {
      const size = props !== null && typeof props === 'object' && typeof props.size === 'number' ? props.size : 18;
      return h(
        'span',
        { style: { display: 'inline-flex', color: 'inherit' } },
        h(PanelGlyph, { size }),
      );
    }

    function ArrowGlyph(direction) {
      return direction === 'back'
        ? h('path', {
            d: 'M14.5 5.5 8 12l6.5 6.5',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            fill: 'none',
          })
        : h('path', {
            d: 'M9.5 5.5 16 12l-6.5 6.5',
            stroke: 'currentColor',
            strokeWidth: 1.8,
            strokeLinecap: 'round',
            strokeLinejoin: 'round',
            fill: 'none',
          });
    }

    /** 工具栏里的四个小图标；颜色一律 currentColor。 */
    function Glyph(props) {
      const kind = props.kind;
      const stroke = { stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', fill: 'none' };
      let children;
      if (kind === 'back' || kind === 'forward') {
        children = ArrowGlyph(kind);
      } else if (kind === 'reload') {
        children = [
          h('path', { key: 'arc', d: 'M12 5.4a6.6 6.6 0 1 1-6.2 4.3', ...stroke }),
          h('path', { key: 'head', d: 'M6 5.4 5.5 9.9l4.4-.8', ...stroke }),
        ];
      } else {
        children = h('path', {
          d: 'M13.5 4.5h6v6M19 5 11.5 12.5M18 13.5v4.2a2 2 0 0 1-2 2H6.8a2 2 0 0 1-2-2V8.3a2 2 0 0 1 2-2h4.2',
          ...stroke,
          strokeWidth: 1.7,
        });
      }
      return h(
        'svg',
        {
          width: 15,
          height: 15,
          viewBox: '0 0 24 24',
          fill: 'none',
          'aria-hidden': 'true',
          style: { display: 'block' },
        },
        children,
      );
    }

    function IconButton(props) {
      const disabled = props.disabled === true;
      return h(
        'button',
        {
          type: 'button',
          title: props.label,
          'aria-label': props.label,
          disabled,
          onClick: disabled ? undefined : props.onClick,
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: 28,
            height: 28,
            padding: 0,
            border: 0,
            borderRadius: 8,
            background: 'transparent',
            color: 'var(--dsw-alias-label-secondary, #555)',
            cursor: disabled ? 'default' : 'pointer',
            opacity: disabled ? 0.35 : 1,
          },
          onMouseEnter: (event) => {
            if (!disabled) event.currentTarget.style.background = 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,.05))';
          },
          onMouseLeave: (event) => {
            event.currentTarget.style.background = 'transparent';
          },
        },
        h(Glyph, { kind: props.kind }),
      );
    }

    function TextButton(props) {
      return h(
        'button',
        {
          type: 'button',
          onClick: props.onClick,
          style: {
            cursor: 'pointer',
            height: 30,
            padding: '0 14px',
            fontSize: 13,
            borderRadius: 8,
            border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
            background: 'transparent',
            color: 'var(--dsw-alias-label-primary, #1a1a1a)',
            flex: 'none',
          },
        },
        props.children,
      );
    }

    // ------------------------------------------------------------------ 主面板

    const PANEL_STYLE = {
      root: {
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        flex: '1 1 auto',
        minHeight: 0,
        minWidth: 0,
        height: '100%',
        boxSizing: 'border-box',
        background: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label-primary, #1a1a1a)',
      },
      bar: {
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        height: 40,
        padding: '0 8px 0 14px',
        boxSizing: 'border-box',
        borderBottom: '0.5px solid var(--dsw-alias-border-l1, rgba(0,0,0,.08))',
        flex: 'none',
      },
      title: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        fontSize: 13,
        fontWeight: 600,
        color: 'var(--dsw-alias-label-primary, #1a1a1a)',
      },
      titleText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      stage: { position: 'relative', display: 'flex', flex: '1 1 auto', minHeight: 0, minWidth: 0 },
      guestHost: { position: 'absolute', inset: 0, display: 'flex' },
      cover: {
        position: 'absolute',
        inset: 0,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 12,
        padding: 32,
        boxSizing: 'border-box',
        textAlign: 'center',
        background: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label-secondary, #555)',
        fontSize: 13,
        lineHeight: 1.6,
      },
    };

    function WebPanel() {
      useLangVersion();
      const settings = useSettings();
      const targetUrl = validUrl(settings.url) || normalizeUrl(settings.url);

      const rootRef = React.useRef(null);
      const hostRef = React.useRef(null);
      const guestRef = React.useRef(null);
      const leaseRef = React.useRef(null);
      const apiRef = React.useRef(undefined);
      const urlRef = React.useRef(targetUrl);
      const appliedRef = React.useRef('');
      const [phase, setPhase] = React.useState('starting');
      const [failure, setFailure] = React.useState('');
      const [nav, setNav] = React.useState({ back: false, forward: false, address: targetUrl });
      // 没有 guest 的时候（租约失败）点重试：把创建流程整个再跑一遍
      const [attempt, setAttempt] = React.useState(0);
      // 「正在打开」迟迟没有结果时补一个重试按钮，避免只能干等
      const [showRetryHint, setShowRetryHint] = React.useState(false);

      urlRef.current = targetUrl;

      // 主面板拿到的是 flex 高度，但如果外层哪天改成了 auto，高度会塌成 0。
      // 这里量自己的盒子兜底：真的没高度时按视口补一个。
      React.useEffect(() => {
        const root = rootRef.current;
        if (!root) return undefined;
        let pinned = false;
        const measure = () => {
          if (pinned) return;
          const rect = root.getBoundingClientRect();
          if (rect.height >= 200) return;
          const viewport = window.innerHeight || 800;
          root.style.height = `${Math.max(320, Math.round(viewport - rect.top - 12))}px`;
          pinned = true;
        };
        measure();
        const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : undefined;
        if (observer) observer.observe(root);
        window.addEventListener('resize', measure);
        return () => {
          if (observer) observer.disconnect();
          window.removeEventListener('resize', measure);
        };
      }, []);

      // 创建 guest。只在挂载时跑一次：切走面板会卸载，切回来重新要租约，
      // 分区不变所以登录态还在。
      React.useEffect(() => {
        let disposed = false;
        let guest;
        let unsubscribe;
        /** 这一次导航是不是失败了：失败后 did-stop-loading 还会来，别把错误盖掉。 */
        let failedLoad = false;

        const api = bridge();
        apiRef.current = api;
        if (!api) {
          setPhase('unsupported');
          return undefined;
        }

        setPhase('starting');
        setFailure('');

        const currentUrl = (element) => {
          try {
            return String(element.getURL?.() ?? '');
          } catch {
            return '';
          }
        };

        api
          .acquire(LEASE_WORKSPACE)
          .then((reservation) => {
            if (disposed) {
              if (reservation && typeof reservation.lease === 'string') api.release(reservation.lease).catch(() => {});
              return;
            }
            if (
              !reservation ||
              typeof reservation.lease !== 'string' ||
              typeof reservation.partition !== 'string'
            ) {
              throw new Error(LEASE_REFUSED);
            }
            leaseRef.current = reservation.lease;

            const element = document.createElement('webview');
            guest = element;
            // partition 与 src 的 `#lease` 都是主进程校验的凭据，缺一个就 attach 不上。
            element.setAttribute('partition', reservation.partition);
            element.setAttribute('src', `about:blank#${reservation.lease}`);
            element.setAttribute('allowpopups', '');
            element.style.cssText =
              'display:flex;width:100%;height:100%;border:0;background:var(--dsw-alias-bg-base, #fff);';

            const syncNav = () => {
              if (disposed) return;
              let back = false;
              let forward = false;
              try {
                back = typeof element.canGoBack === 'function' && element.canGoBack();
              } catch {
                /* 还没就绪 */
              }
              try {
                forward = typeof element.canGoForward === 'function' && element.canGoForward();
              } catch {
                /* 还没就绪 */
              }
              setNav((previous) =>
                previous.back === back && previous.forward === forward ? previous : { ...previous, back, forward },
              );
            };

            element.addEventListener('dom-ready', () => {
              if (disposed) return;
              if (currentUrl(element).startsWith('about:blank')) {
                const agent = guestUserAgent();
                try {
                  if (agent && typeof element.setUserAgent === 'function') element.setUserAgent(agent);
                } catch {
                  /* UA 设不上也继续，只是可能被站点判成异常环境 */
                }
                appliedRef.current = urlRef.current;
                try {
                  element.loadURL(urlRef.current);
                } catch (error) {
                  setPhase('failed');
                  setFailure(error instanceof Error ? error.message : String(error));
                }
                return;
              }
              setPhase('ready');
              syncNav();
            });

            // 新的一次导航开始：上一轮的错误作废
            element.addEventListener('did-start-loading', () => {
              if (disposed) return;
              failedLoad = false;
            });

            element.addEventListener('did-stop-loading', () => {
              if (disposed) return;
              // 失败的那一次也会触发 stopping，此时错误提示必须留着
              if (failedLoad) return;
              if (!currentUrl(element).startsWith('about:blank')) {
                setPhase('ready');
                setFailure('');
              }
              syncNav();
            });

            element.addEventListener('did-navigate', (event) => {
              if (disposed || typeof event.url !== 'string') return;
              if (event.url.startsWith('about:blank')) return;
              setNav((previous) => ({ ...previous, address: event.url }));
              syncNav();
            });

            element.addEventListener('did-navigate-in-page', (event) => {
              if (disposed || typeof event.url !== 'string') return;
              setNav((previous) => ({ ...previous, address: event.url }));
              syncNav();
            });

            element.addEventListener('did-fail-load', (event) => {
              if (disposed || event.isMainFrame === false) return;
              // -3 = ERR_ABORTED，导航被打断不是错误
              if (event.errorCode === -3) return;
              failedLoad = true;
              setPhase('failed');
              setFailure(String(event.errorDescription || event.errorCode || ''));
            });

            // 站点自己开的弹窗：http(s) 就地打开，其它忽略
            unsubscribe = api.onOpenRequested(reservation.lease, (target) => {
              if (disposed || typeof target !== 'string') return;
              if (!/^https?:/i.test(target)) return;
              try {
                element.loadURL(target);
              } catch {
                /* ignore */
              }
            });

            if (hostRef.current) hostRef.current.appendChild(element);
            guestRef.current = element;
          })
          .catch((error) => {
            if (disposed) return;
            setPhase('failed');
            setFailure(error instanceof Error ? error.message : String(error));
          });

        return () => {
          disposed = true;
          try {
            unsubscribe?.();
          } catch {
            /* ignore */
          }
          const lease = leaseRef.current;
          leaseRef.current = null;
          guestRef.current = null;
          appliedRef.current = '';
          if (api && typeof lease === 'string') api.release(lease).catch(() => {});
          try {
            guest?.remove();
          } catch {
            /* ignore */
          }
        };
      }, [attempt]);

      // 设置里改了网址：还挂着就重新导航过去
      React.useEffect(() => {
        const element = guestRef.current;
        if (!element) return;
        if (appliedRef.current === targetUrl) return;
        appliedRef.current = targetUrl;
        try {
          setPhase('starting');
          setFailure('');
          element.loadURL(targetUrl);
        } catch (error) {
          setPhase('failed');
          setFailure(error instanceof Error ? error.message : String(error));
        }
      }, [targetUrl]);

      // 「正在打开」最多等 12 秒；超过就给个重试按钮，别让人对着转圈干等
      React.useEffect(() => {
        if (phase !== 'starting') {
          setShowRetryHint(false);
          return undefined;
        }
        const timer = setTimeout(() => setShowRetryHint(true), 12000);
        return () => clearTimeout(timer);
      }, [phase]);

      const retry = () => {
        setFailure('');
        setPhase('starting');
        const element = guestRef.current;
        if (!element) {
          setAttempt((value) => value + 1);
          return;
        }
        appliedRef.current = targetUrl;
        try {
          element.loadURL(targetUrl);
        } catch (error) {
          setPhase('failed');
          setFailure(error instanceof Error ? error.message : String(error));
        }
      };

      const goBack = () => {
        try {
          guestRef.current?.goBack?.();
        } catch {
          /* ignore */
        }
      };
      const goForward = () => {
        try {
          guestRef.current?.goForward?.();
        } catch {
          /* ignore */
        }
      };
      const reload = () => {
        try {
          guestRef.current?.reload?.();
        } catch {
          /* ignore */
        }
      };

      const cover =
        phase === 'unsupported'
          ? h(
              'div',
              { style: PANEL_STYLE.cover },
              h('div', null, t('panel.unsupported')),
              h(TextButton, { onClick: () => openExternal(targetUrl) }, t('panel.external')),
            )
          : phase === 'failed'
            ? h(
                'div',
                { style: PANEL_STYLE.cover },
                h(
                  'div',
                  { style: { color: 'var(--dsw-alias-state-error-primary, #d1483b)' } },
                  failureText(failure),
                ),
                h(TextButton, { onClick: retry }, t('panel.retry')),
              )
            : phase === 'starting'
              ? h(
                  'div',
                  { style: PANEL_STYLE.cover },
                  h('div', null, t('panel.starting')),
                  showRetryHint ? h(TextButton, { onClick: retry }, t('panel.retry')) : null,
                )
              : null;

      return h(
        'div',
        { ref: rootRef, style: PANEL_STYLE.root, 'data-dsh-web-panel': 'root' },
        h(
          'div',
          { style: PANEL_STYLE.bar },
          h(
            'div',
            { style: PANEL_STYLE.title },
            h(PanelGlyph, { size: 15 }),
            h('span', { style: PANEL_STYLE.titleText }, panelLabel()),
          ),
          h(
            'div',
            { style: { display: 'flex', alignItems: 'center', gap: 2, flex: 'none' } },
            h(IconButton, { kind: 'back', label: t('panel.back'), disabled: !nav.back, onClick: goBack }),
            h(IconButton, { kind: 'forward', label: t('panel.forward'), disabled: !nav.forward, onClick: goForward }),
            h(IconButton, { kind: 'reload', label: t('panel.reload'), onClick: reload }),
            h(IconButton, {
              kind: 'external',
              label: t('panel.external'),
              onClick: () => openExternal(nav.address || targetUrl),
            }),
          ),
        ),
        h(
          'div',
          { style: PANEL_STYLE.stage },
          h('div', { ref: hostRef, style: PANEL_STYLE.guestHost }),
          cover,
        ),
      );
    }

    // ------------------------------------------------------------------ 设置页

    const INPUT_BORDER = 'var(--dsw-alias-border-l2, rgba(0,0,0,.12))';
    const INPUT_BORDER_FOCUS = 'var(--dsw-alias-brand-primary, #3F6AE0)';

    function focusRing(event) {
      event.currentTarget.style.borderColor = INPUT_BORDER_FOCUS;
    }

    function blurRing(event) {
      event.currentTarget.style.borderColor = INPUT_BORDER;
    }

    const SETTINGS_STYLE = {
      // 外层已经是 DSH 设置面板自己的滚动区（padding 0 24px 24px），
      // 这里不要再套一层内边距和滚动条，否则内容比每个自带分页都往里缩一截。
      page: { display: 'flex', flexDirection: 'column', boxSizing: 'border-box', paddingBottom: 8 },
      section: {
        display: 'flex',
        flexDirection: 'column',
        gap: 8,
        padding: '16px 0',
        borderBottom: '0.5px solid var(--dsw-alias-border-l2, rgba(0,0,0,.12))',
      },
      sectionLast: { display: 'flex', flexDirection: 'column', gap: 8, padding: '16px 0 0' },
      sectionTitle: { fontSize: 14, fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1a1a1a)' },
      hint: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary, #8a8a8a)' },
      error: { fontSize: 12, lineHeight: 1.6, color: 'var(--dsw-alias-state-error-primary, #d1483b)' },
      row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, fontSize: 13 },
      value: { color: 'var(--dsw-alias-label-secondary, #555)' },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        height: 32,
        padding: '0 10px',
        fontSize: 13,
        borderRadius: 8,
        border: `1px solid ${INPUT_BORDER}`,
        background: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label-primary, #1a1a1a)',
        outline: 'none',
      },
      actionRow: { display: 'flex', justifyContent: 'flex-end', paddingTop: 4 },
    };

    function SettingsPage() {
      useLangVersion();
      const settings = useSettings();
      const [draftUrl, setDraftUrl] = React.useState(settings.url);
      const [urlError, setUrlError] = React.useState('');

      const commitUrl = (raw, normalize) => {
        const candidate = normalize ? normalizeUrl(raw) : raw.trim();
        const valid = validUrl(candidate);
        if (valid === undefined) {
          setUrlError(t('settings.url.invalid'));
          return;
        }
        setUrlError('');
        if (normalize) setDraftUrl(valid);
        setStore({ url: valid });
      };

      const reset = () => {
        setUrlError('');
        setDraftUrl(DEFAULT_URL);
        setStore({ label: '', url: DEFAULT_URL });
      };

      const embedded = bridge() !== undefined;

      return h(
        'div',
        { style: SETTINGS_STYLE.page },
        h(
          'div',
          { style: SETTINGS_STYLE.section },
          h('div', { style: SETTINGS_STYLE.sectionTitle }, t('settings.open')),
          h('input', {
            type: 'text',
            value: settings.label,
            placeholder: t('panel.defaultLabel'),
            maxLength: 40,
            'aria-label': t('settings.open'),
            onChange: (event) => setStore({ label: event.target.value }),
            onFocus: focusRing,
            onBlur: blurRing,
            style: SETTINGS_STYLE.input,
          }),
          h('div', { style: SETTINGS_STYLE.hint }, t('settings.open.hint')),
        ),
        h(
          'div',
          { style: SETTINGS_STYLE.section },
          h('div', { style: SETTINGS_STYLE.sectionTitle }, t('settings.url')),
          h('input', {
            type: 'text',
            value: draftUrl,
            placeholder: DEFAULT_URL,
            spellCheck: false,
            'aria-label': t('settings.url'),
            // 边打字边导航会把半截域名当成网址去连接，所以只在失焦/回车时才真正生效
            onChange: (event) => {
              setDraftUrl(event.target.value);
              if (urlError.length > 0) setUrlError('');
            },
            onFocus: focusRing,
            onBlur: (event) => {
              blurRing(event);
              commitUrl(draftUrl, true);
            },
            onKeyDown: (event) => {
              if (event.key === 'Enter') commitUrl(draftUrl, true);
            },
            style: SETTINGS_STYLE.input,
          }),
          urlError.length > 0
            ? h('div', { style: SETTINGS_STYLE.error }, urlError)
            : h('div', { style: SETTINGS_STYLE.hint }, t('settings.url.hint')),
          h('div', { style: SETTINGS_STYLE.actionRow }, h(TextButton, { onClick: reset }, t('settings.reset'))),
        ),
        h(
          'div',
          { style: SETTINGS_STYLE.sectionLast },
          h('div', { style: SETTINGS_STYLE.sectionTitle }, t('settings.status')),
          h(
            'div',
            { style: SETTINGS_STYLE.row },
            h('span', { style: SETTINGS_STYLE.hint }, t('settings.status.engine')),
            h(
              'span',
              { style: SETTINGS_STYLE.value },
              embedded ? t('settings.status.engine.ok') : t('settings.status.engine.desktopOnly'),
            ),
          ),
          h(
            'div',
            { style: SETTINGS_STYLE.row },
            h('span', { style: SETTINGS_STYLE.hint }, t('settings.status.entry')),
            h('span', { style: SETTINGS_STYLE.value }, t('settings.status.entry.value', { label: panelLabel() })),
          ),
          h('div', { style: SETTINGS_STYLE.hint }, t('settings.preview', { label: panelLabel() })),
        ),
      );
    }

    // ------------------------------------------------------------------- apply

    function apply(ctx) {
      // 单例：热重载 / 重复激活时先把上一个实例拆干净，否则同名 id 会撞车
      const previous = globalThis.__dshWebPanelDispose;
      if (typeof previous === 'function') {
        try {
          previous();
        } catch {
          /* ignore */
        }
        globalThis.__dshWebPanelDispose = undefined;
      }

      loadStore();

      const disposers = [];
      const safely = (what, run) => {
        try {
          const dispose = run();
          if (typeof dispose === 'function') disposers.push(dispose);
        } catch (error) {
          console.error(`[dsh-web-panel] failed to register ${what}`, error);
        }
      };

      // 文案字典交给 DSH 的 locale 服务；语言切换时让已挂载的界面重渲染
      safely('locale', () =>
        ctx.effect(() => {
          const offDict = ctx.locale.register(NS, MESSAGES);
          t = ctx.locale.bind(NS);
          const offSwitch = ctx.locale.subscribe(() => {
            for (const listener of [...langListeners]) {
              try {
                listener();
              } catch {
                /* ignore */
              }
            }
          });
          return () => {
            try {
              offSwitch?.();
            } catch {
              /* ignore */
            }
            try {
              offDict?.();
            } catch {
              /* ignore */
            }
            t = fallbackT;
          };
        }, 'dsh-web-panel.locale'),
      );

      // 左侧工具栏入口：id 同时是 main 插槽的 key。
      // 侧栏只在插槽登记簿变化时重新同步文字（它不订阅我们的设置），所以
      // 改完名要把这一行销毁再注册一次，名字才会立刻出现在左侧。
      safely('panel entry', () => {
        let offEntry;
        let timer;
        const register = () => {
          try {
            offEntry?.();
          } catch {
            /* ignore */
          }
          offEntry = ctx.slots.inject('sidebar.panellist', () =>
            ctx.slots.register(
              { name: 'sidebar.panellist', id: PANEL_KEY, order: 30, label: () => panelLabel() },
              PanelGlyph,
            ),
          );
        };
        const sync = () => {
          clearTimeout(timer);
          timer = setTimeout(register, 150);
        };
        storeListeners.add(sync);
        register();
        return () => {
          storeListeners.delete(sync);
          clearTimeout(timer);
          try {
            offEntry?.();
          } catch {
            /* ignore */
          }
        };
      });

      // 主区域：入口被选中时渲染网页
      safely('main panel', () =>
        ctx.slots.inject('main', () =>
          ctx.slots.register({ name: 'main', key: PANEL_KEY }, WebPanel),
        ),
      );

      // 设置页：一页 + 一个导航图标
      safely('settings section', () =>
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register(
            { name: 'settings.section', id: SETTINGS_ID, order: 45, label: () => t('section.label') },
            SettingsPage,
          ),
        ),
      );
      safely('settings icon', () =>
        ctx.slots.inject('settings.section.icon', () =>
          ctx.slots.register({ name: 'settings.section.icon', id: SETTINGS_ID }, SettingsGlyph),
        ),
      );

      const cleanup = () => {
        for (const dispose of disposers) {
          try {
            dispose();
          } catch {
            /* ignore */
          }
        }
        disposers.length = 0;
      };
      globalThis.__dshWebPanelDispose = cleanup;
      return cleanup;
    }

    return { apply, inject: ['slots', 'locale'] };
  },
});
