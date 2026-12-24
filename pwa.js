/* Keep installation separate from login, task data and unsaved form drafts. */
(() => {
  'use strict';
  const button = document.getElementById('installApp');
  const dialog = document.getElementById('installDialog');
  const promptButton = document.getElementById('installNow');
  const feedback = document.getElementById('installFeedback');
  const connection = document.getElementById('connectionStatus');
  const displayMode = window.matchMedia('(display-mode: standalone)');
  let deferredPrompt = null;
  let installed = false;
  let prompting = false;
  const standalone = () => installed || displayMode.matches || navigator.standalone === true;

  function refresh() {
    button.hidden = standalone();
    promptButton.hidden = !deferredPrompt || standalone();
    button.disabled = promptButton.disabled = prompting;
  }
  function closeHelp() {
    if (typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
    if (!button.hidden) button.focus();
  }
  function openHelp(message = '') {
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const android = /Android/.test(navigator.userAgent);
    document.getElementById('installIOS').hidden = android;
    document.getElementById('installAndroid').hidden = ios;
    document.getElementById('installDesktop').hidden = ios || android;
    document.getElementById('installError').textContent = message;
    document.getElementById('installError').hidden = !message;
    refresh();
    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
  }
  async function install() {
    if (standalone() || prompting) return;
    if (!deferredPrompt) return openHelp();
    // A browser prompt is single-use and must be opened by a user gesture.
    const event = deferredPrompt;
    deferredPrompt = null;
    prompting = true;
    refresh();
    try {
      await event.prompt();
      await event.userChoice;
    } catch {
      openHelp('Use as instruções abaixo para instalar pelo menu do navegador.');
    } finally {
      prompting = false;
      refresh();
    }
  }
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    deferredPrompt = event;
    refresh();
  });
  window.addEventListener('appinstalled', () => {
    installed = true;
    deferredPrompt = null;
    refresh();
    if (dialog.open) closeHelp();
    feedback.textContent = 'Brasa instalado. Abra pelo ícone na tela inicial ou na lista de aplicativos.';
    feedback.hidden = false;
  });
  displayMode.addEventListener?.('change', () => {
    refresh();
    if (standalone() && dialog.open) closeHelp();
  });
  button.addEventListener('click', install);
  promptButton.addEventListener('click', install);
  document.getElementById('closeInstall').addEventListener('click', closeHelp);
  function updateConnection() { connection.hidden = navigator.onLine !== false; }
  window.addEventListener('online', updateConnection);
  window.addEventListener('offline', updateConnection);
  updateConnection();
  refresh();

  async function registerWorker() {
    if (!('serviceWorker' in navigator) || !window.isSecureContext) return;
    try {
      await navigator.serviceWorker.register(new URL('./sw.js', document.baseURI), {
        scope: new URL('./', document.baseURI).pathname,
        updateViaCache: 'none'
      });
    } catch (error) {
      // Installation instructions still work when a browser disallows workers.
      console.warn('Brasa: não foi possível preparar a página sem conexão.', error);
    }
  }
  if (document.readyState === 'complete') registerWorker();
  else window.addEventListener('load', registerWorker, {once:true});
})();
