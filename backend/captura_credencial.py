import os
import firebase_admin
from firebase_admin import auth as firebase_auth
from fastapi import Depends, HTTPException, Request

if not firebase_admin._apps:
    firebase_admin.initialize_app(options={"projectId": os.environ["FIREBASE_PROJECT_ID"]})

def get_current_user(request: Request) -> dict:
    token = ""
    for header in ("x-forwarded-authorization", "x-app-authorization", "authorization"):
        val = (request.headers.get(header) or "").strip()
        if val:
            token = val[7:].strip() if val.lower().startswith("bearer ") else val
            break

    if not token:
        raise HTTPException(status_code=401, detail="Token ausente")

    try:
        decoded = firebase_auth.verify_id_token(token)
    except Exception:
        raise HTTPException(status_code=401, detail="Token inválido o expirado")

    email = (decoded.get("email") or "").lower()
    return {
        "uid": decoded.get("uid", ""),
        "email": email,
        "usuario": email.split("@")[0] if "@" in email else email,
    }

# Ejemplo de uso en cualquier endpoint para guardar el log en BigQuery:
# @app.post("/api/interaccion")
# def registrar_interaccion(payload: dict, user: dict = Depends(get_current_user)):
#     # Aquí ya tienes user["email"], user["usuario"] y user["uid"] verificados
#     # para insertarlos directo en tu tabla de BigQuery.
#     return {"status": "ok", "registrado_por": user["email"]}