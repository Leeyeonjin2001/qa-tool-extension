(function() {
  'use strict';

  // MAIN world에서 실행 — window.alert/confirm override
  // chrome.storage 접근 불가하므로 CustomEvent로 content script에 전달
  const originalAlert = window.alert.bind(window);
  const originalConfirm = window.confirm.bind(window);

  window.alert = function(message) {
    window.dispatchEvent(new CustomEvent('qa-alert-captured', {
      detail: { type: 'alert', message: String(message), timestamp: new Date().toISOString(), page: location.pathname }
    }));
    return originalAlert(message);
  };

  window.confirm = function(message) {
    const result = originalConfirm(message);
    window.dispatchEvent(new CustomEvent('qa-alert-captured', {
      detail: { type: 'confirm', message: String(message), result: result, timestamp: new Date().toISOString(), page: location.pathname }
    }));
    return result;
  };
})();
