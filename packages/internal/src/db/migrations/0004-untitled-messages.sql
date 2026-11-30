UPDATE sessions
SET title = bangent_title_from_messages(messages),
    auto_title = CASE WHEN auto_title = 'Untitled' THEN '' ELSE auto_title END
WHERE title = 'Untitled'
  AND messages <> '[]'
  AND bangent_title_from_messages(messages) IS NOT NULL;
