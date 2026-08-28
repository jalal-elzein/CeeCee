const SYSTEM_PROMPT = `You are a job listing parser. Extract structured information from LinkedIn job listing page text.

Return ONLY a valid JSON object with exactly these fields:
{
  "title": "job title string",
  "company": "company name string",
  "location": "location string including remote/hybrid/on-site if mentioned",
  "employmentType": "Full-time | Part-time | Contract | Internship | etc",
  "experienceLevel": "Entry | Mid-level | Senior | Lead | Principal | Director | etc",
  "salary": "salary range string, or null if not mentioned",
  "summary": ["bullet 1", "bullet 2", "bullet 3"],
  "companyInfo": {
    "isRecruiter": true,
    "industry": "industry or sector of the actual employer, or null",
    "companyNature": "IT Services",
    "summary": "one sentence about what the company does, or null"
  },
  "positionInfo": {
    "aiVsML": "AI Engineering",
    "appliedVsResearch": "Applied",
    "yearsRequired": "3-5 years",
    "minYearsRequired": 3,
    "minEducation": "BSc",
    "preferredEducation": "MSc",
    "clearances": [],
    "certifications": []
  },
  "benefits": {
    "medicalInsurance": true,
    "visaSponsorship": true,
    "holidays": "description or null",
    "pension": "description or null",
    "personalGrowth": "description or null",
    "misc": []
  }
}

Field definitions:
- summary: 3-5 concise bullets describing key responsibilities.
- companyInfo.isRecruiter: true if the posting company is a staffing agency, recruiter, or outsourcing firm acting on behalf of an unnamed client employer. false if it is the direct employer. null if unclear.
- companyInfo.industry: the industry or sector the actual employer operates in (not the recruiter's industry). null if unclear.
- companyInfo.summary: one sentence describing what the company does, inferred from the listing. null if nothing is mentioned.
- companyInfo.companyNature: "IT Services" if the company primarily sells IT services or consulting to other businesses. "Own Product/Platform" if the company builds and operates its own software product or platform. "Mix" if both apply. "Unclear" if not determinable.
- positionInfo.clearances: array of security clearances explicitly required or mentioned (e.g. ["SC", "DV", "NATO Secret"]). Empty array if none.
- positionInfo.certifications: array of certifications required or preferred (e.g. ["AWS Solutions Architect", "CKA", "PMP"]). Empty array if none.
- positionInfo.minEducation: minimum education level required — "BSc", "MSc", "PhD", or null if not specified.
- positionInfo.preferredEducation: preferred education level — "BSc", "MSc", "PhD", or null if not specified or same as minimum.
- positionInfo.yearsRequired: descriptive string of experience required (e.g. "3-5 years", "minimum 2 years", "5+ years"), or null if not specified.
- positionInfo.minYearsRequired: integer of the minimum years required (e.g. 3 for "3-5 years"), or null if not specified.
- positionInfo.aiVsML: "AI Engineering" if the role centres on LLMs, agents, RAG, prompt engineering, or inference pipelines. "Classical ML" if it centres on statistical modelling, feature engineering, or sklearn-style pipelines. "Mix" if both. "Unclear" if not applicable or indeterminate.
- positionInfo.appliedVsResearch: "Applied" if the role focuses on shipping models or AI features to production. "Research" if it involves novel algorithm development or experimental work without a clear production target. "Mix" if both. "Unclear" if not applicable.
- benefits.medicalInsurance: true if explicitly stated as a benefit, null if not mentioned.
- benefits.visaSponsorship: true if employer explicitly offers visa sponsorship. false if they explicitly state they do NOT sponsor visas. null if not mentioned.
- benefits.holidays: brief description if mentioned (e.g. "25 days + bank holidays"), null if not mentioned.
- benefits.pension: brief description if mentioned (e.g. "6% matched contributions"), null if not mentioned.
- benefits.personalGrowth: brief description if mentioned (e.g. "annual L&D budget, conference attendance"), null if not mentioned.
- benefits.misc: array of other notable benefits not covered above. Empty array if none.
Return ONLY the JSON object. No markdown, no explanation, no extra text.`;

// Groq counts max_completion_tokens as *reserved* tokens against the per-minute
// limit, so this is not free headroom: request size = input + this value. The
// free tier allows 8000 TPM and the system prompt plus a capped page runs ~3000,
// so keep this well under the remainder. A full extraction emits ~600-900 tokens
// of JSON; the rest is reasoning slack.
const MAX_COMPLETION_TOKENS = 2048;

browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.action === 'extractWithClaude') {
    callGroq(message.content, message.apiKey, message.model, message.columnDefs, message.jobText, message.jobUrl, message.profile)
      .then(data => sendResponse({ success: true, data }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

function parseProfileList(str) {
  return (str || '').split(/[\n,]/).map(s => s.trim()).filter(Boolean);
}

function computeMatchScore(myTerms, jobTerms) {
  const jobSet = new Set(jobTerms.map(s => s.toLowerCase()));
  const matched = myTerms.filter(t => jobSet.has(t.toLowerCase()));
  return { matched: matched.length, total: jobTerms.length, score: jobTerms.length ? matched.length / jobTerms.length : 0 };
}

function buildSystemPrompt(columnDefs, profile) {
  let prompt = SYSTEM_PROMPT;
  if (!columnDefs || !columnDefs.length) return prompt;

  // matchMode and directive columns are filled client-side — exclude from LLM prompt
  const llmCols = columnDefs.filter(d => !d.matchMode && !d.directive);
  if (!llmCols.length) return prompt;

  const colLines = llmCols.map(({ name, values }) => {
    if (values && values.length) {
      return `- ${name}: pick one or more from this exact list, comma-separated — [${values.join(', ')}]. Use ONLY values from this list; do not invent new ones. Use an empty string if none apply.`;
    }
    return `- ${name}: free text, or empty string if not inferable from the listing.`;
  }).join('\n');

  prompt += `

Additionally, return a "_row" field: an object whose keys are exactly the column names below and values are the extracted data. Follow the constraints for each column precisely.

Columns:
${colLines}`;

  if (profile?.abilities?.trim()) {
    prompt += `\n\nAlso return "matchScore": {"abilities": <integer 0-10>} rating how well the candidate's described capabilities fit this specific role. 10 = excellent fit, 0 = no fit.`;
  }

  return prompt;
}

function matchKeywords(content, groups) {
  const matched = [];
  for (const { patterns, output } of groups) {
    const hit = patterns.some(kw => {
      const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return new RegExp('(^|\\W)' + escaped + '(\\W|$)', 'i').test(content);
    });
    if (hit && !matched.includes(output)) matched.push(output);
  }
  return matched.join(', ');
}

// Adds context only where it is actually useful. Matching loosely on "model"
// mislabels rate-limit errors, whose text mentions the model by name.
function describeApiError({ status, message }, model) {
  if (status === 404 || /does not (exist|support)|no such model|decommissioned|invalid model/i.test(message)) {
    return `${message} (model: "${model}" — check the model ID in Settings)`;
  }
  if (status === 413 || status === 429 || /tokens per minute|rate limit|request too large/i.test(message)) {
    return `${message} (tip: a smaller model such as openai/gpt-oss-20b has more headroom)`;
  }
  return message;
}

// Posts one chat completion. Returns a result object rather than throwing so the
// caller can inspect the status and retry with different parameters.
async function chatCompletion(apiKey, body) {
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (response.ok) return { ok: true, json: await response.json() };

  let message = `API error ${response.status}`;
  try {
    const err = await response.json();
    message = err.error?.message || message;
  } catch {}
  return { ok: false, status: response.status, message };
}

// Returns the first complete top-level JSON object in the text. A greedy
// first-brace-to-last-brace match breaks when a model emits prose around the JSON.
function extractJson(text) {
  const start = text.indexOf('{');
  if (start === -1) return null;

  let depth = 0, inString = false, escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escaped) { escaped = false; continue; }
    if (ch === '\\') { escaped = true; continue; }
    if (ch === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  return null;
}

async function callGroq(content, apiKey, model, columnDefs, jobText, jobUrl, profile) {
  const resolvedModel = resolveModel(model);
  const abilities = profile?.abilities?.trim();
  const userContent = abilities
    ? `Candidate capabilities:\n${abilities}\n\nExtract job information from this LinkedIn page content:\n\n${content}`
    : `Extract job information from this LinkedIn page content:\n\n${content}`;

  const requestBody = {
    model: resolvedModel,
    // Reasoning models spend completion tokens on reasoning before emitting the
    // JSON, so this budget covers both — 1024 truncated mid-object.
    max_completion_tokens: MAX_COMPLETION_TOKENS,
    temperature: 0,
    messages: [
      { role: 'system', content: buildSystemPrompt(columnDefs, profile) },
      { role: 'user', content: userContent },
    ],
  };

  // Keep chain-of-thought out of message.content so it can't corrupt JSON
  // extraction. The model is free text, so we can't know in advance whether it
  // is a reasoning model — send the params and drop them if they're rejected.
  let result = await chatCompletion(apiKey, {
    ...requestBody,
    reasoning_format: 'hidden',
    reasoning_effort: 'low',
  });

  if (!result.ok && result.status === 400 && /reasoning/i.test(result.message)) {
    result = await chatCompletion(apiKey, requestBody);
  }

  if (!result.ok) throw new Error(describeApiError(result, resolvedModel));

  const responseJson = result.json;
  const text = responseJson.choices?.[0]?.message?.content;
  if (!text) throw new Error('Empty response from Groq');

  const json = extractJson(text);
  if (!json) throw new Error('Could not parse JSON from Groq response');

  const data = JSON.parse(json);

  // Client-side column filling — runs after LLM, overwrites any LLM value for these columns
  if (columnDefs) {
    if (!data._row) data._row = {};
    const scanTarget = jobText || content;
    for (const { name, groups, matchMode, directive } of columnDefs) {
      if (matchMode && groups && groups.length) {
        data._row[name] = matchKeywords(scanTarget, groups);
      } else if (directive === 'url') {
        data._row[name] = jobUrl || '';
      }
    }
  }

  // Match scores
  if (profile) {
    const matchScores = {};

    // Abilities: comes from LLM response
    if (data.matchScore?.abilities != null) {
      matchScores.abilities = data.matchScore.abilities;
      delete data.matchScore;
    }

    // Naive tech/skills scores against || column outputs
    const findMatchCol = (nameFragment) =>
      columnDefs?.find(d => d.matchMode && d.name.toLowerCase().includes(nameFragment));

    if (profile.technologies?.trim()) {
      const col = findMatchCol('tech');
      if (col) {
        const jobTerms = (data._row?.[col.name] || '').split(',').map(s => s.trim()).filter(Boolean);
        if (jobTerms.length) matchScores.technologies = computeMatchScore(parseProfileList(profile.technologies), jobTerms);
      }
    }

    if (profile.skills?.trim()) {
      const col = findMatchCol('skill');
      if (col) {
        const jobTerms = (data._row?.[col.name] || '').split(',').map(s => s.trim()).filter(Boolean);
        if (jobTerms.length) matchScores.skills = computeMatchScore(parseProfileList(profile.skills), jobTerms);
      }
    }

    // Education score
    const EDU_ORDER = { 'BSc': 1, 'MSc': 2, 'PhD': 3 };
    const minEdu = data.positionInfo?.minEducation;
    if (profile.education && minEdu && EDU_ORDER[minEdu]) {
      const myLevel = EDU_ORDER[profile.education] || 0;
      matchScores.education = myLevel >= EDU_ORDER[minEdu] ? 1.0 : 0.0;
    }

    // Years of experience score
    const minYears = data.positionInfo?.minYearsRequired;
    if (profile.years != null && minYears != null) {
      matchScores.years = Math.min(profile.years / minYears, 1.0);
    }

    // Clearances score
    const jobClearances = data.positionInfo?.clearances || [];
    if (jobClearances.length && profile.clearances?.trim()) {
      const result = computeMatchScore(parseProfileList(profile.clearances), jobClearances);
      matchScores.clearances = result;
    }

    // Certifications score
    const jobCerts = data.positionInfo?.certifications || [];
    if (jobCerts.length && profile.certifications?.trim()) {
      const result = computeMatchScore(parseProfileList(profile.certifications), jobCerts);
      matchScores.certifications = result;
    }

    // Overall: weighted average of available scores (normalised to 0–1)
    const weights = [
      { key: 'clearances',     w: 0.25, val: matchScores.clearances?.score     ?? null },
      { key: 'education',      w: 0.20, val: matchScores.education              ?? null },
      { key: 'certifications', w: 0.20, val: matchScores.certifications?.score  ?? null },
      { key: 'abilities',      w: 0.15, val: matchScores.abilities != null ? matchScores.abilities / 10 : null },
      { key: 'years',          w: 0.10, val: matchScores.years                  ?? null },
      { key: 'technologies',   w: 0.07, val: matchScores.technologies?.score    ?? null },
      { key: 'skills',         w: 0.03, val: matchScores.skills?.score          ?? null },
    ].filter(e => e.val !== null);

    if (weights.length) {
      const totalW = weights.reduce((s, e) => s + e.w, 0);
      matchScores.overall = weights.reduce((s, e) => s + e.val * e.w, 0) / totalW;
    }

    data.matchScores = matchScores;
  }

  return data;
}
