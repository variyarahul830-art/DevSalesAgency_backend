-- Each customer belongs to one salesperson; the admin can reassign.
ALTER TABLE customers ADD COLUMN assigned_salesperson_id BIGINT REFERENCES users(id);
CREATE INDEX idx_customers_salesperson ON customers(assigned_salesperson_id);
