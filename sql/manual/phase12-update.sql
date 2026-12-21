-- Phase 12: in-app notifications. Run once on TiDB before deploying the API. Safe to re-run.
CREATE TABLE IF NOT EXISTS notifications (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id    BIGINT UNSIGNED NOT NULL,
  kind       VARCHAR(40)  NOT NULL,
  title      VARCHAR(160) NOT NULL,
  body       VARCHAR(400) NOT NULL DEFAULT '',
  link       VARCHAR(300) NULL,
  read_at    DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY idx_notif_user (user_id, id),
  KEY idx_notif_unread (user_id, read_at),
  KEY idx_notif_created (created_at),
  CONSTRAINT fk_notif_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
