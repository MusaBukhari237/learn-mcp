-- Provision the personal company and its initial owner with the user insert.
-- Later sign-ins never recreate a membership that was deliberately removed.
CREATE UNIQUE INDEX member_user_company_unique ON "member" ("userId", "organizationId");

CREATE TRIGGER create_personal_company
AFTER INSERT ON "user"
BEGIN
  INSERT INTO "organization" ("id", "name", "slug", "createdAt")
  VALUES ('personal-' || NEW.id, 'Personal company', 'personal-' || NEW.id, NEW.createdAt);

  INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
  VALUES ('owner-' || NEW.id, 'personal-' || NEW.id, NEW.id, 'owner', NEW.createdAt);
END;
