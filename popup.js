// Popup 스크립트 — 토글 상태 동기화 및 세션 목록 열기
const qaToggle = document.getElementById('qaToggle');
const feedbackCount = document.getElementById('feedbackCount');
const sessionListBtn = document.getElementById('sessionListBtn');

const QA_STATE_KEY = 'qa-popup-state';

// 현재 탭의 content script에서 상태 가져오고 storage에도 저장
function syncStatus() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (!tabs[0]) return;
    chrome.tabs.sendMessage(tabs[0].id, { action: 'get-status' }, (res) => {
      if (chrome.runtime.lastError) {
        // content script 응답 없으면 storage에서 복원
        chrome.storage.local.get(QA_STATE_KEY, (data) => {
          const saved = data[QA_STATE_KEY];
          if (saved) {
            qaToggle.checked = saved.active || false;
            feedbackCount.textContent = saved.feedbackCount || 0;
          }
        });
        return;
      }
      if (res) {
        qaToggle.checked = res.active;
        feedbackCount.textContent = res.feedbackCount;
        // storage에 상태 저장
        chrome.storage.local.set({ [QA_STATE_KEY]: { active: res.active, feedbackCount: res.feedbackCount } });
      }
    });
  });
}

// QA 모드 토글 — 직접 탭에 메시지 전송 + storage 저장
qaToggle.addEventListener('change', () => {
  const isActive = qaToggle.checked;
  chrome.storage.local.set({ [QA_STATE_KEY]: { active: isActive, feedbackCount: parseInt(feedbackCount.textContent) || 0 } });
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'toggle-qa', state: isActive });
    }
  });
});

// 세션 목록 열기
sessionListBtn.addEventListener('click', () => {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    if (tabs[0]) {
      chrome.tabs.sendMessage(tabs[0].id, { action: 'open-session-list' });
    }
  });
  window.close();
});

syncStatus();
