"""Offline API tests for the owner-only browser login. No live account is used."""
from dataclasses import replace
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient


ORIGIN = "https://frostfire.test"
DEVICE = {"X-Frostfire-Device": "1", "Sec-Fetch-Site": "same-origin"}
POST = {**DEVICE, "Origin": ORIGIN}
ADMIN = {"X-Admin-Token": "testing-only-admin-credential"}
BIND = "/api/owner/device/bind"
RESUME = "/api/owner/device/resume"
REVOKE = "/api/owner/device/revoke"
USAGE = "/api/admin/usage"
ME = "/api/auth/me"


def auth(token):
    return {"Authorization": f"Bearer {token}"}


class OwnerDeviceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with patch.dict(os.environ, {
            "OPENAI_API_KEY": "test-only", "JWT_SECRET": "test-signing-key-" * 3,
            "DATABASE_BACKEND": "sqlite", "DATABASE_URL": "", "RENDER": "false",
        }):
            from backend import config, database, main, security, owner_device
        cls.database = database
        cls.main = main
        cls.config = config
        cls.security = security
        cls.cookie = owner_device.COOKIE

    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.settings = replace(
            self.config.settings, database_backend="sqlite", database_url="",
            database_path=Path(root.name) / "device.db", owner_id=2,
            admin_dashboard_token=ADMIN["X-Admin-Token"], jwt_secret="offline-key-" * 4,
        )
        for module in (self.database, self.main, self.security):
            mock = patch.object(module, "settings", self.settings)
            mock.start()
            self.addCleanup(mock.stop)
        self.database.init_db()
        self.database.init_db()
        for name in ("ordinary", "owner"):
            user = self.database.create_user(name, "not-a-password", self.main.PRIVACY_VERSION)
            token = self.main.token_response(user)["access_token"]
            setattr(self, name, auth(token))
        # Avoid background refreshers. The database has already been initialized.
        self.client = TestClient(self.main.app, base_url=ORIGIN)
        self.addCleanup(self.client.close)
        self.bind_headers = {**self.owner, **ADMIN, **POST}

    def bind(self):
        response = self.client.post(BIND, headers=self.bind_headers)
        self.assertEqual(response.status_code, 204, response.text)
        self.assertFalse(response.content)
        return response

    def resume(self):
        response = self.client.post(RESUME, headers=POST)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["Cache-Control"], "no-store")
        self.assertIs(response.json()["owner_usage"], True)
        self.assertEqual(response.json()["user"]["id"], 2)
        self.assertNotIn(self.client.cookies[self.cookie], response.text)
        self.assertNotIn(ADMIN["X-Admin-Token"], response.text)
        return auth(response.json()["access_token"])

    def test_owner_id_must_be_explicit_and_valid(self):
        for value in ("", "-1", "0", "2.0", "1e2", "９", str(2**63)):
            with patch.dict(os.environ, {"FROSTFIRE_OWNER_ID": value}):
                self.assertIsNone(self.config._owner_id())
        with patch.dict(os.environ, {"FROSTFIRE_OWNER_ID": "42"}):
            self.assertEqual(self.config._owner_id(), 42)
        with patch.object(self.main, "settings", replace(self.settings, owner_id=None)):
            self.assertEqual(self.client.post(BIND, headers=self.bind_headers).status_code, 503)
            self.assertEqual(self.client.post(RESUME, headers=POST).status_code, 401)

    def test_bind_needs_both_credentials_and_explicit_owner(self):
        for headers, status in (
            ({**ADMIN, **POST}, 401), ({**self.owner, **POST}, 401),
            ({**self.bind_headers, "X-Admin-Token": "invalid"}, 401),
            ({**self.bind_headers, **self.ordinary}, 403),
        ):
            self.assertEqual(self.client.post(BIND, headers=headers).status_code, status)
        self.assertNotIn(self.cookie, self.client.cookies)
        self.assertEqual(self.client.post(RESUME, headers=POST).status_code, 401)

    def test_cookie_security_and_no_sliding_expiry(self):
        response = self.bind()
        value = self.client.cookies[self.cookie]
        self.assertTrue(self.cookie.startswith("__Host-"))
        header = response.headers["set-cookie"].lower()
        for token in ("secure", "httponly", "samesite=strict", "path=/", "max-age=604800"):
            self.assertIn(token, header)
        self.assertNotIn("domain=", header)
        with self.database.connect() as con:
            row = con.execute("SELECT * FROM users WHERE id=2").fetchone()
            self.assertNotIn(value, str(dict(row)))
            self.assertNotIn(ADMIN["X-Admin-Token"], str(dict(row)))
            self.assertEqual(len(row["owner_device_digest"]), 64)
            expires = row["owner_device_expires"]
        bearer = self.resume()
        with self.database.connect() as con:
            self.assertEqual(con.execute(
                "SELECT owner_device_expires FROM users WHERE id=2"
            ).fetchone()[0], expires)
            con.execute("UPDATE users SET owner_device_expires=1 WHERE id=2")
        self.assertEqual(self.client.post(RESUME, headers=POST).status_code, 401)
        self.assertEqual(self.client.get(ME, headers=bearer).status_code, 401)

    def test_recovered_user_and_read_only_usage(self):
        self.bind()
        bearer = self.resume()
        self.assertEqual(self.client.get(ME, headers=bearer).json()["username"], "owner")
        self.assertEqual(self.client.get(USAGE, headers=DEVICE).status_code, 401)
        self.assertEqual(self.client.get(USAGE, headers=bearer).status_code, 401)
        self.assertEqual(self.client.get(USAGE, headers={**DEVICE, **self.ordinary}).status_code, 403)
        self.assertEqual(self.client.get(USAGE, headers={**DEVICE, **self.owner}).status_code, 200)
        self.assertEqual(self.client.get(USAGE, headers={**DEVICE, **bearer}).status_code, 200)
        self.assertEqual(self.client.get(USAGE, headers=ADMIN).status_code, 200)
        denied = self.client.post("/api/future-radar/sources", headers={**POST, **bearer}, json={})
        self.assertEqual(denied.status_code, 401)
        self.client.cookies.clear()
        self.assertEqual(self.client.get(ME, headers=bearer).status_code, 401)
        self.assertEqual(self.client.get(ME, headers=self.owner).status_code, 200)
        self.assertEqual(self.client.get(ME, headers=self.ordinary).status_code, 200)

    def test_12_domain_private_data_and_admin_separation(self):
        self.main.init_finance_schema(self.database.connect)
        self.main.save_model_run(self.database.connect, 1, "acquisition", {}, {})
        saved = self.main.save_model_run(self.database.connect, 2, "lifecycle", {}, {})
        self.bind()
        bearer = self.resume()
        response = self.client.get("/api/finance/models/history", headers=bearer)
        self.assertEqual(response.status_code, 200)
        self.assertEqual([row["id"] for row in response.json()["items"]], [saved["id"]])
        # The usage permission never grants access to monitor recovery.
        denied = self.client.get(
            "/api/integrations/chatgpt-monitor/recovery/status",
            headers={**DEVICE, **bearer},
        )
        self.assertEqual(denied.status_code, 401)
        self.client.post(REVOKE, headers=POST)
        response = self.client.get("/api/finance/models/history", headers=bearer)
        self.assertEqual(response.status_code, 401)

    def test_origin_and_custom_header_gate(self):
        self.bind()
        for headers in (
            {"Origin": ORIGIN}, DEVICE, {**POST, "Origin": "https://elsewhere.test"},
            {**POST, "Sec-Fetch-Site": "cross-site"}, {**POST, "Origin": "null"},
        ):
            for path in (BIND, RESUME, REVOKE):
                result = self.client.post(path, headers={**ADMIN, **self.owner, **headers})
                self.assertEqual(result.status_code, 403)
        result = self.client.post("http://frostfire.test" + BIND, headers=self.bind_headers)
        self.assertEqual(result.status_code, 403)
        self.assertEqual(self.client.get(USAGE, headers={
            **self.owner, **DEVICE, "Sec-Fetch-Site": "same-site"
        }).status_code, 403)
        self.resume()

    def test_revoke_removes_server_record_and_blocks_replay(self):
        self.bind()
        old = self.client.cookies[self.cookie]
        bearer = self.resume()
        result = self.client.post(REVOKE, headers=POST)
        self.assertEqual(result.status_code, 204)
        self.assertNotIn(self.cookie, self.client.cookies)
        self.assertEqual(self.client.post(REVOKE, headers=POST).status_code, 204)
        self.client.cookies.set(self.cookie, old)
        self.assertEqual(self.client.post(RESUME, headers=POST).status_code, 401)
        self.assertEqual(self.client.get(ME, headers=bearer).status_code, 401)

    def test_new_binding_disables_old_cookie_and_old_bearer(self):
        self.bind()
        first = self.client.cookies[self.cookie]
        old = self.resume()
        self.bind()
        self.assertNotEqual(self.client.cookies[self.cookie], first)
        self.assertEqual(self.client.get(ME, headers=old).status_code, 401)
        other = TestClient(self.main.app, base_url=ORIGIN)
        self.addCleanup(other.close)
        other.cookies.set(self.cookie, first)
        self.assertEqual(other.post(RESUME, headers=POST).status_code, 401)
        self.assertEqual(other.post(REVOKE, headers=POST).status_code, 204)
        self.resume()

    def test_credential_rotation_and_account_deletion(self):
        self.bind()
        bearer = self.resume()
        for changes in ({"admin_dashboard_token": ""}, {"admin_dashboard_token": "rotated"},
                        {"jwt_secret": "rotated-key-" * 4}, {"owner_id": 1}, {"owner_id": None}):
            with patch.object(self.main, "settings", replace(self.settings, **changes)):
                self.assertEqual(self.client.post(RESUME, headers=POST).status_code, 401)
                self.assertEqual(self.client.get(ME, headers=bearer).status_code, 401)
        self.database.delete_user(2)
        self.database.create_user("owner", "different", self.main.PRIVACY_VERSION)
        self.assertEqual(self.client.post(RESUME, headers=POST).status_code, 401)

    def test_sql_translates_through_postgres_bridge(self):
        from backend.storage import compile_sql

        statements = []

        class Capture:
            rowcount = 1

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            def execute(self, sql, params):
                statements.append(compile_sql(sql, params))
                return self

            def fetchone(self):
                return None

        with patch.object(self.database, "connect", Capture):
            self.database.bind_owner_device(2, "digest", 1)
            self.database.get_device_user(2, "digest", 1)
            self.database.revoke_owner_device(2, "digest")
        self.assertEqual(len(statements), 3)
        for statement in statements:
            self.assertEqual(statement.sql.count("%s"), len(statement.parameters))
            self.assertNotIn("'digest'", statement.sql)


if __name__ == "__main__":
    unittest.main()
