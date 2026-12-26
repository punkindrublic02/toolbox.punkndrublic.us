"""Run with python tools/test_asset_manager.py."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import asset_manager as manager


class CatalogTest(unittest.TestCase):
    def test_changes(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            with patch.multiple(manager, ROOT=root, DB=root/'test.sqlite'), patch.object(
                manager, 'catalog', return_value=[('cab', 123, 'TextAsset', 'Example', 'assets/test.txt')]
            ) as reader:
                file = root/'__data'
                file.write_bytes(b'first')
                client = manager.app.test_client()
                manager.scan()
                self.assertIn(b'Example', client.get('/?kind=&q=TEST.txt&state=new').data)
                self.assertNotIn(b'Example', client.get('/').data)
                self.assertEqual(client.post('/scan').status_code,403)
                manager.scan()
                reader.assert_called_once()
                self.assertIn(b'Example', client.get('/?kind=&state=unchanged').data)
                file.write_bytes(b'second')
                manager.scan()
                self.assertIn(b'Example', client.get('/?kind=&state=changed').data)
                file.unlink()
                manager.scan()
                page = client.get('/?kind=').data
                self.assertNotIn(b'Example', page)
                self.assertIn(b'1 removed', page)


if __name__ == '__main__':
    unittest.main()
