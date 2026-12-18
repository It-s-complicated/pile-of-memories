INSERT INTO memory_labels(id, name, name_key, kind, description) VALUES
  ('00000000-0000-4000-8000-000000000001', 'Web development', 'web development', 'tag', 'Creating, maintaining, or deploying websites and web applications: frontend, backend, browser APIs, web frameworks, styling, and web architecture. Applies to personal projects, employed work, and general web development knowledge.'),
  ('00000000-0000-4000-8000-000000000002', 'Job', 'job', 'tag', 'The owner''s employment, employer, and work as an employed software engineer: company matters, team collaboration, professional responsibilities, and practices for doing that job well. General software topics without a work context do not qualify.'),
  ('00000000-0000-4000-8000-000000000003', 'Personal development', 'personal development', 'tag', 'Deliberate self-improvement: things the owner can do better in life, including habits, mindset, communication, curiosity, and developing personal skills. Includes ways to improve at work when self-improvement is central. Building software, planning a personal project, technical facts, or routine tasks alone do not qualify unless the memory is about improving the owner''s own abilities or behavior.'),
  ('00000000-0000-4000-8000-000000000004', 'Project', 'project', 'tag', 'Personal projects the owner wants to build, is building, or maintains, mainly websites, web apps, and other software. Includes project ideas, planning, implementation, and progress. Employer projects and generic development advice alone do not qualify.'),
  ('00000000-0000-4000-8000-000000000005', 'AI', 'ai', 'topic', 'Artificial intelligence, language models, AI assistants, and their capabilities or use.'),
  ('00000000-0000-4000-8000-000000000006', 'Local-first', 'local-first', 'topic', 'Software that keeps data on the user''s device and works offline, with optional synchronization.'),
  ('00000000-0000-4000-8000-000000000007', 'CSS', 'css', 'topic', 'CSS styling, layout, and presentation of web pages.'),
  ('00000000-0000-4000-8000-000000000008', 'Hosting', 'hosting', 'topic', 'Deploying and operating software on servers or hosting platforms.'),
  ('00000000-0000-4000-8000-000000000009', 'Vue', 'vue', 'topic', 'Building software with the Vue JavaScript framework and its ecosystem.'),
  ('00000000-0000-4000-8000-000000000010', 'React', 'react', 'topic', 'Building software with the React JavaScript library and its ecosystem.'),
  ('00000000-0000-4000-8000-000000000011', 'Finance', 'finance', 'topic', 'Money, budgeting, saving, investing, and financial decisions.');
--> statement-breakpoint

CREATE VIEW analytics_ai_enrichment_daily_attempts AS
SELECT
  date(created_at / 1000, 'unixepoch') AS day,
  count(*) AS attempts,
  count(*) FILTER (WHERE status = 'succeeded') AS successes,
  count(*) FILTER (WHERE status = 'failed') AS failures,
  count(*) FILTER (WHERE status = 'started') AS in_progress,
  count(*) FILTER (WHERE status = 'succeeded') * 1.0 /
    NULLIF(count(*) FILTER (WHERE status IN ('succeeded', 'failed')), 0) AS success_rate
FROM analytics_ai_enrichment_attempts
GROUP BY date(created_at / 1000, 'unixepoch');
--> statement-breakpoint

CREATE VIEW analytics_ai_enrichment_failure_counts AS
SELECT error_code, count(*) AS failures
FROM analytics_ai_enrichment_attempts
WHERE status = 'failed'
GROUP BY error_code;
--> statement-breakpoint

CREATE VIEW analytics_ai_enrichment_latency AS
SELECT
  provider,
  model,
  prompt_version,
  percentile_cont(latency_ms, 0.5) AS median_latency_ms,
  percentile_cont(latency_ms, 0.95) AS p95_latency_ms
FROM analytics_ai_enrichment_attempts
WHERE latency_ms IS NOT NULL
GROUP BY provider, model, prompt_version;
--> statement-breakpoint

CREATE VIEW analytics_ai_enrichment_daily_usage AS
SELECT
  date(created_at / 1000, 'unixepoch') AS day,
  sum(prompt_tokens) AS prompt_tokens,
  sum(completion_tokens) AS completion_tokens,
  sum(total_tokens) AS total_tokens,
  sum(provider_cost) AS provider_cost
FROM analytics_ai_enrichment_attempts
GROUP BY date(created_at / 1000, 'unixepoch');
--> statement-breakpoint

CREATE VIEW analytics_ai_enrichment_review_sources AS
SELECT result_source, count(*) AS saved_reviews
FROM analytics_ai_enrichment_reviews
GROUP BY result_source;
--> statement-breakpoint

CREATE VIEW analytics_ai_exploration_daily AS
SELECT date(created_at / 1000, 'unixepoch') AS day, operation, count(*) AS attempts,
  count(*) FILTER (WHERE status = 'succeeded') AS successes,
  count(*) FILTER (WHERE status = 'failed') AS failures,
  count(*) FILTER (WHERE status = 'started') AS incomplete,
  percentile_cont(latency_ms, 0.5) AS median_latency_ms,
  percentile_cont(latency_ms, 0.95) AS p95_latency_ms,
  sum(prompt_tokens) AS prompt_tokens, sum(completion_tokens) AS completion_tokens,
  sum(total_tokens) AS total_tokens, sum(provider_cost) AS provider_cost
FROM analytics_ai_exploration_runs GROUP BY date(created_at / 1000, 'unixepoch'), operation;
--> statement-breakpoint

CREATE VIEW analytics_ai_exploration_funnel AS
SELECT session_id,
  count(*) FILTER (WHERE event = 'opened') AS opened,
  count(*) FILTER (WHERE event = 'card_added' AND selection_source = 'suggested') AS suggested_cards_added,
  count(*) FILTER (WHERE event = 'card_added' AND selection_source = 'manual') AS manual_cards_added,
  count(*) FILTER (WHERE event = 'draft_selected') AS drafts_selected,
  count(*) FILTER (WHERE event = 'draft_cancelled') AS drafts_cancelled,
  count(*) FILTER (WHERE event = 'idea_saved') AS ideas_saved,
  min(created_at) AS first_event_at, max(created_at) AS last_event_at
FROM analytics_ai_exploration_events GROUP BY session_id;
--> statement-breakpoint

CREATE VIEW analytics_ai_enrichment_acceptance AS
SELECT attempts.prompt_version,
  avg(reviews.title_exact_match) FILTER (WHERE attempts.title_source = 'generated') AS exact_title_acceptance,
  avg(reviews.retained_tag_count * 1.0 / NULLIF(reviews.generated_tag_count, 0)) AS generated_tag_acceptance,
  avg(reviews.retained_tag_count * 1.0 / NULLIF(reviews.final_tag_count, 0)) AS final_tag_coverage,
  avg(reviews.added_tag_count) AS average_added_tag_count,
  avg(reviews.removed_tag_count) AS average_removed_tag_count
FROM analytics_ai_enrichment_reviews AS reviews
JOIN analytics_ai_enrichment_attempts AS attempts ON attempts.id = reviews.attempt_id
WHERE reviews.result_source IN ('ai', 'cache') GROUP BY attempts.prompt_version;
