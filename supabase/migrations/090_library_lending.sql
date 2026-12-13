CREATE TABLE IF NOT EXISTS library_books (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  author TEXT CHECK (author IS NULL OR length(author) <= 200),
  isbn TEXT CHECK (isbn IS NULL OR length(isbn) <= 40),
  total_copies INTEGER NOT NULL CHECK (total_copies BETWEEN 1 AND 5000),
  created_by UUID NOT NULL REFERENCES profiles(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_library_books_title ON library_books (title);

CREATE TABLE IF NOT EXISTS library_book_loans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  book_id UUID NOT NULL REFERENCES library_books(id),
  teacher_id UUID NOT NULL REFERENCES profiles(id),
  issued_by UUID NOT NULL REFERENCES profiles(id),
  status TEXT NOT NULL DEFAULT 'awaiting_receipt'
    CHECK (status IN ('awaiting_receipt', 'issued', 'return_requested', 'returned')),
  issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  receipt_confirmed_at TIMESTAMPTZ,
  return_requested_at TIMESTAMPTZ,
  return_confirmed_by UUID REFERENCES profiles(id),
  return_confirmed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_library_book_loans_book_status
  ON library_book_loans (book_id, status);
CREATE INDEX IF NOT EXISTS idx_library_book_loans_teacher
  ON library_book_loans (teacher_id, issued_at DESC);

ALTER TABLE library_books ENABLE ROW LEVEL SECURITY;
ALTER TABLE library_book_loans ENABLE ROW LEVEL SECURITY;

GRANT SELECT, INSERT ON library_books TO mrs_app;
GRANT UPDATE (title, author, isbn, total_copies, updated_at) ON library_books TO mrs_app;
GRANT SELECT, INSERT ON library_book_loans TO mrs_app;
GRANT UPDATE (status, receipt_confirmed_at, return_requested_at, return_confirmed_by, return_confirmed_at)
  ON library_book_loans TO mrs_app;

DROP POLICY IF EXISTS library_books_read ON library_books;
CREATE POLICY library_books_read ON library_books
  FOR SELECT TO mrs_app
  USING (app_user_role() IN ('deputy', 'teacher', 'senior_teacher'));
DROP POLICY IF EXISTS library_books_insert ON library_books;
CREATE POLICY library_books_insert ON library_books
  FOR INSERT TO mrs_app
  WITH CHECK (app_user_role() = 'deputy' AND created_by = app_user_id());
DROP POLICY IF EXISTS library_books_update ON library_books;
CREATE POLICY library_books_update ON library_books
  FOR UPDATE TO mrs_app
  USING (app_user_role() = 'deputy')
  WITH CHECK (app_user_role() = 'deputy');

DROP POLICY IF EXISTS library_book_loans_read ON library_book_loans;
CREATE POLICY library_book_loans_read ON library_book_loans
  FOR SELECT TO mrs_app
  USING (app_user_role() = 'deputy' OR teacher_id = app_user_id());
DROP POLICY IF EXISTS library_book_loans_insert ON library_book_loans;
CREATE POLICY library_book_loans_insert ON library_book_loans
  FOR INSERT TO mrs_app
  WITH CHECK (
    app_user_role() = 'deputy'
    AND issued_by = app_user_id()
    AND EXISTS (
      SELECT 1 FROM profiles p
      WHERE p.id = teacher_id
        AND p.role IN ('teacher', 'senior_teacher')
        AND p.status = 'active'
    )
  );
DROP POLICY IF EXISTS library_book_loans_teacher_update ON library_book_loans;
CREATE POLICY library_book_loans_teacher_update ON library_book_loans
  FOR UPDATE TO mrs_app
  USING (
    app_user_role() IN ('teacher', 'senior_teacher')
    AND teacher_id = app_user_id()
    AND status IN ('awaiting_receipt', 'issued')
  )
  WITH CHECK (
    app_user_role() IN ('teacher', 'senior_teacher')
    AND teacher_id = app_user_id()
    AND status IN ('issued', 'return_requested')
  );
DROP POLICY IF EXISTS library_book_loans_deputy_update ON library_book_loans;
CREATE POLICY library_book_loans_deputy_update ON library_book_loans
  FOR UPDATE TO mrs_app
  USING (app_user_role() = 'deputy' AND status = 'return_requested')
  WITH CHECK (app_user_role() = 'deputy' AND status = 'returned');
