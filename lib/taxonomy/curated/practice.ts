import type { CuratedFamily } from './types';

/** Prescribed ways of working (design doc: "Method is a prescribed way of working an organization adopts"). */
export const methods: CuratedFamily = {
  family: 'Methods',
  category: 'method',
  entries: [
    { name: 'Agile', aliases: ['Agile methodology', 'Agile methodologies', 'Agile development'], caseSensitive: true },
    { name: 'Scrum', satisfies: ['Agile'] },
    { name: 'Kanban', satisfies: ['Agile'] },
    { name: 'CI/CD', aliases: ['continuous integration', 'continuous delivery', 'continuous deployment', 'CICD'] },
    { name: 'Infrastructure as code', aliases: ['IaC', 'infrastructure-as-code'] },
    { name: 'GitOps' },
    { name: 'DevOps' },
    { name: 'MLOps' },
    { name: 'Test-driven development', aliases: ['TDD', 'test driven development'] },
    { name: 'Microservices', aliases: ['microservice architecture'], onet: ['Microservices Architecture'] },
    // Case-sensitive so "REST" never matches "the rest of the team".
    { name: 'REST APIs', aliases: ['REST', 'RESTful', 'RESTful APIs', 'REST API'], caseSensitive: true },
    { name: 'A/B testing', aliases: ['A/B tests', 'AB testing', 'split testing', 'online experimentation', 'online experiments'] },
  ],
  groups: [{ name: 'Agile frameworks', members: ['Scrum', 'Kanban'] }],
};

/**
 * Bodies of knowledge. Flat by design: no groups and no "satisfies" links,
 * so "computer vision" never counts toward "machine learning" (design doc,
 * "Domain is flat"). What this section adds is aliases — domains are
 * written many ways, and British and American spellings both appear.
 */
export const domains: CuratedFamily = {
  family: 'Domains',
  category: 'domain',
  entries: [
    // Deliberately absent: Artificial intelligence, Data science, Data
    // analysis, Statistics, Software engineering. They're named in nearly
    // every technical posting, mostly in passing ("use AI tools"), and a
    // posting yields few enough scored terms that each one missing from a
    // profile cost a large share of the score without saying anything about
    // fit. Re-adding one makes it count again for every posting.
    { name: 'Machine learning', aliases: ['ML', 'machine-learning'] },
    { name: 'Deep learning', aliases: ['deep-learning', 'neural networks'] },
    { name: 'Natural language processing', aliases: ['NLP'] },
    { name: 'Computer vision' },
    { name: 'Large language models', aliases: ['LLM', 'LLMs', 'large language model'] },
    { name: 'Generative AI', aliases: ['GenAI', 'Gen AI', 'generative artificial intelligence'] },
    { name: 'Retrieval-augmented generation', aliases: ['RAG', 'retrieval augmented generation'], caseSensitive: true },
    { name: 'Prompt engineering' },
    { name: 'Fine-tuning', aliases: ['fine tuning', 'finetuning'] },
    {
      name: 'Recommender systems',
      aliases: [
        'recommender system',
        'recommendation systems',
        'recommendation system',
        'recommendation engines',
        'recommendation engine',
        'RecSys',
      ],
    },
    { name: 'Information retrieval' },
    { name: 'Search relevance', aliases: ['search ranking', 'relevance ranking'] },
    { name: 'Learning to rank', aliases: ['learning-to-rank', 'LTR', 'ranking models'] },
    { name: 'Personalization', aliases: ['personalisation'] },
    { name: 'Reinforcement learning', aliases: ['RL'] },
    { name: 'Causal inference' },
    { name: 'Time series', aliases: ['time-series', 'time series analysis', 'time series forecasting'] },
    { name: 'Forecasting' },
    { name: 'Anomaly detection' },
    { name: 'Fraud detection' },
    { name: 'Speech recognition', aliases: ['ASR', 'automatic speech recognition'] },
    { name: 'Bayesian statistics', aliases: ['Bayesian inference', 'Bayesian methods', 'Bayesian modelling', 'Bayesian modeling'] },
    { name: 'Experimental design', aliases: ['design of experiments', 'experiment design'] },
    { name: 'Feature engineering' },
    { name: 'Data visualization', aliases: ['data visualisation', 'data viz'] },
    { name: 'Data engineering' },
    { name: 'Distributed systems' },
    { name: 'Computer science' },
    { name: 'Mathematics', aliases: ['maths', 'math'] },
    { name: 'Physics' },
    { name: 'Electrical engineering' },
    { name: 'Operations research' },
    // Not bare "optimization": postings use it for performance tuning and SEO far more than for the mathematical field.
    { name: 'Mathematical optimization', aliases: ['mathematical optimisation', 'convex optimization', 'convex optimisation'] },
  ],
  groups: [],
};
