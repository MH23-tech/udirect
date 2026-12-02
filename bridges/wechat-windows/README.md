# UDirect WeChat 3.9.x Windows Bridge (Older Laptop)

Safe, low-volume local bridge for UDirect's 2 Chinese/Uyghur partner WeChat groups (`Logistic` & `AZAMAT`).

## Setup Checklist (Zero Risk to Main Accounts)
1. Use the **aged secondary WeChat account** (never Azamat's or the logistician's main account).
2. Warm up the account on a phone for 2–3 days first; update linked SIM if needed.
3. On the dedicated older Windows laptop:
   - Install **WeChat Desktop 3.9.x** and turn **OFF Auto-Updates**.
   - Turn **ON Auto-Download files** in WeChat Settings.
   - Disable Windows sleep mode so the laptop stays awake.
4. Install Python 3.10+ and run:
   ```powershell
   pip install -r requirements.txt
   $env:UDIR_BACKEND_URL = "http://YOUR_BACKEND_HOST:3000"
   $env:WECHAT_BRIDGE_SECRET = "your-shared-secret"
   $env:WECHAT_GROUP_LOGISTIC = "Logistic"
   $env:WECHAT_GROUP_AZAMAT = "AZAMAT"
   $env:WECHAT_FILESTORAGE_DIR = "C:\Users\...\Documents\WeChat Files\wxid_xxx\FileStorage\File"
   $env:WECHAT_SEND_ENABLED = "false"   # Keep Read-Only for first 1-2 weeks
   python bridge.py
   ```
