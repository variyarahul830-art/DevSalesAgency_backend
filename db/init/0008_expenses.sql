CREATE TABLE expense_categories (
  id serial PRIMARY KEY,
  name varchar(80) NOT NULL CHECK (name = btrim(name) AND name <> '')
);
CREATE UNIQUE INDEX expense_categories_name_key ON expense_categories (lower(name));
INSERT INTO expense_categories (name) VALUES
  ('Petrol'), ('Transport'), ('Rent'), ('Office supplies'), ('Repairs'), ('Other');

CREATE TABLE expenses (
  id serial PRIMARY KEY,
  expense_date date NOT NULL,
  category_id integer NOT NULL REFERENCES expense_categories(id),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  note varchar(300)
);
CREATE INDEX expenses_date_idx ON expenses (expense_date, id);
ALTER TABLE expense_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
