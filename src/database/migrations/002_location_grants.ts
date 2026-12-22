/**
 * STK-02: users act only at locations they are granted. Existing users keep what they could see:
 * associates get their home location, managers and auditors get every existing location.
 */
export const locationGrantsMigration = `
CREATE TABLE IF NOT EXISTS location_grants (
  user_id TEXT NOT NULL REFERENCES users(id),
  location_id TEXT NOT NULL REFERENCES locations(id),
  PRIMARY KEY (user_id, location_id)
);

CREATE INDEX IF NOT EXISTS location_grants_location_idx
  ON location_grants (location_id, user_id);

INSERT INTO location_grants (user_id, location_id)
SELECT id, home_location_id FROM users WHERE role = 'associate'
ON CONFLICT DO NOTHING;

INSERT INTO location_grants (user_id, location_id)
SELECT users.id, locations.id
FROM users CROSS JOIN locations
WHERE users.role IN ('inventory_manager', 'auditor')
ON CONFLICT DO NOTHING;
`;
