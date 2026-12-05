# Handle webhooks safely, in Python (Flask). The guide shows the region of this file;
# sites/docs/test/samples.test.ts checks that every name it takes from `weaveos` exists
# in sdks/python, with the arguments it passes.
import os

from flask import request

# #region verify
from weaveos import construct_event

event = construct_event(request.get_data(as_text=True),
                        request.headers.get("WeaveOS-Signature"),
                        os.environ["WEAVEOS_WEBHOOK_SECRET"])
# #endregion
