# Handle webhooks safely, in Python (Flask). The guide shows the region of this file;
# sites/docs/test/python-samples.test.ts checks that every name it takes from `certa` exists
# in sdks/python, with the arguments it passes.
import os

from flask import request

# #region verify
from certa import construct_event

event = construct_event(request.get_data(as_text=True),
                        request.headers.get("Certa-Signature"),
                        os.environ["CERTA_WEBHOOK_SECRET"])
# #endregion
