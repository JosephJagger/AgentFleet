// Runs independently of React, even if the application or a language chunk stalls.
(() => {
  // Keep worker recovery independent of the main bundle and window.load. A
  // stalled bundle must not prevent an installed app from receiving this fix.
  if ("serviceWorker" in navigator && location.protocol === "https:") {
    void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).catch(() => {});
  }
  const status = document.getElementById("startup-status");
  const retry = document.getElementById("startup-retry");
  if (!status || !retry) return;
  const messages = {
    "zh-CN": ["正在打开工作台…", "加载时间较长，请检查网络后重试。", "重新加载"],
    "zh-TW": ["正在開啟工作區…", "載入時間較長，請確認網路連線後再試。", "重新載入"],
    en: ["Opening your workspace…", "This is taking longer than usual. Check your connection and try again.", "Reload"],
    ja: ["ワークスペースを開いています…", "読み込みに時間がかかっています。接続を確認して再試行してください。", "再読み込み"],
    ko: ["워크스페이스를 여는 중…", "로딩이 지연되고 있습니다. 네트워크 연결을 확인한 후 다시 시도해 주세요.", "새로고침"],
    de: ["Arbeitsbereich wird geöffnet…", "Das Laden dauert länger als erwartet. Prüfe deine Verbindung und versuche es erneut.", "Neu laden"],
    fr: ["Ouverture de votre espace de travail…", "Le chargement prend plus de temps que prévu. Vérifiez votre connexion et réessayez.", "Recharger"],
    es: ["Abriendo tu espacio de trabajo…", "La carga está tardando más de lo habitual. Comprueba tu conexión e inténtalo de nuevo.", "Volver a cargar"],
    it: ["Apertura dell’area di lavoro…", "Il caricamento sta richiedendo più tempo del previsto. Controlla la connessione e riprova.", "Ricarica"],
    nl: ["Je werkruimte wordt geopend…", "Het laden duurt langer dan verwacht. Controleer je verbinding en probeer het opnieuw.", "Opnieuw laden"],
    "pt-BR": ["Abrindo seu espaço de trabalho…", "O carregamento está demorando mais que o normal. Verifique sua conexão e tente novamente.", "Recarregar"],
  };
  let preferred;
  try { preferred = localStorage.getItem("agentfleet.locale"); } catch { /* Storage is optional. */ }
  const languages = [preferred, ...(navigator.languages || []), navigator.language].filter(Boolean);
  let selected = "en";
  for (const language of languages) {
    const normalized = language.toLowerCase();
    const key = Object.keys(messages).find(key => key.toLowerCase() === normalized)
      || (/^zh(?:-|$)/.test(normalized) ? (/hant|tw|hk|mo/.test(normalized) ? "zh-TW" : "zh-CN") : normalized.startsWith("pt") ? "pt-BR" : normalized.split("-")[0]);
    if (messages[key]) { selected = key; break; }
  }
  const [loading, stalled, reload] = messages[selected];
  status.textContent = loading;
  retry.textContent = reload;
  retry.addEventListener("click", async () => {
    retry.disabled = true;
    // Only the app shell cache is removed. Cookies, drafts and preferences stay.
    // The user explicitly requests this recovery; never reload automatically.
    let timer;
    const clear = (async () => {
      try {
        if ("caches" in window) {
          const keys = await caches.keys();
          await Promise.all(keys.filter(key => key.startsWith("agentfleet-shell-")).map(key => caches.delete(key)));
        }
        if ("serviceWorker" in navigator) {
          const registrations = await navigator.serviceWorker.getRegistrations();
          await Promise.all(registrations.filter(registration => registration.scope === `${location.origin}/`).map(registration => registration.unregister()));
        }
      } catch { /* Reload remains available if storage is blocked. */ }
    })();
    await Promise.race([clear, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
    clearTimeout(timer);
    location.reload();
  });
  // No polling or automatic reload: a retry is always the user's choice.
  setTimeout(() => {
    if (!status.isConnected) return;
    status.textContent = stalled;
    retry.hidden = false;
  }, 15000);
})();
