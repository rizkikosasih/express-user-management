DROP PROCEDURE IF EXISTS sp_count_active_users_by_role;
DELIMITER $$
CREATE PROCEDURE sp_count_active_users_by_role()
BEGIN
SELECT role, COUNT(*) as total
FROM users
WHERE deleted_at IS NULL
GROUP BY role
ORDER BY role ASC;
END $$
DELIMITER ;
