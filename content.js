browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'extractJobContent') {
    const jobText = extractJobText();
    sendResponse({
      content: jobText.slice(0, 8000),
      jobText,
      jobUrl: findJobUrl(),
    });
  }
  return true;
});

function findJobUrl() {
  const selectors = [
    '.jobs-unified-top-card__job-title a',
    '.job-details-jobs-unified-top-card__job-title a',
    '.job-details-jobs-unified-top-card__job-title h1 a',
    'h1 a[href*="/jobs/"]',
    'a[href*="/jobs/view/"]',
  ];
  for (const sel of selectors) {
    const el = document.querySelector(sel);
    if (el?.href) return el.href;
  }
  if (window.location.href.includes('/jobs/')) return window.location.href;
  return '';
}

function extractJobText() {
  const specificSelectors = [
    '.jobs-unified-top-card',
    '.job-details-jobs-unified-top-card',
    '.jobs-description',
    '.jobs-details',
    '.jobs-box__html-content',
    '.job-view-layout',
  ];

  const seen = new Set();
  let text = '';

  for (const selector of specificSelectors) {
    const el = document.querySelector(selector);
    if (el && !seen.has(el)) {
      seen.add(el);
      text += el.innerText + '\n\n';
    }
  }

  if (!text.trim()) {
    const fallback = document.querySelector('main') || document.body;
    text = fallback.innerText;
  }

  return text.trim();
}
