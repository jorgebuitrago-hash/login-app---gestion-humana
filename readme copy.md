
#  1: escribir public/config.js en local con los datos de Firebase
# esto (window.__GESTION_HUMANA_CONFIG__ =) se cambia en config


@'
window.__GESTION_HUMANA_CONFIG__ = {
  firebaseConfig: {
    apiKey: "AIzaSyA9Yq4In6co40Xd9zyG0XYZwmPX4q468OE",
    authDomain: "kn-co-aids-bienestar.firebaseapp.com",
    projectId: "kn-co-aids-bienestar",
    storageBucket: "kn-co-aids-bienestar.firebasestorage.app",
    messagingSenderId: "1006091871924",
    appId: "1:1006091871924:web:b3a810b6f3f71b3dc959e1"
  },
  gatewayUrl: "",
  dominioSintetico: "konecta.com",
  minutosInactividad: 30
};
'@ | Set-Content -Path .\public\config.js -Encoding UTF8


# 2  Crear el sitio, ajsutar en config j son con el nombnre especifico  y desplegar asi

$PROJECT_ID = "kn-co-aids-bienestar"
$SITE_ID    = "gestion-humana-login"

# 3solo la primera ves # .\firebase-tools-win.exe hosting:sites:create $SITE_ID --project $PROJECT_ID
.\firebase-tools-win.exe use $PROJECT_ID
.\firebase-tools-win.exe deploy --only hosting


# 4 obtener <MANAGED_SERVICE_HOST> y crear la config
$PROJECT_ID = "kn-co-aids-bienestar"
$API_ID     = "konecta-pulso-api"
$CONFIG_ID  = "konecta-pulso-cfg-v1"
$REGION     = "us-central1"

# A- Crear la API si aún no existe y obtener el managedService
gcloud api-gateway apis create $API_ID --project=$PROJECT_ID
$HOST_SERVICE = gcloud api-gateway apis describe $API_ID --project=$PROJECT_ID --format="value(managedService)"
$HOST_SERVICE

# B- Sustituir <MANAGED_SERVICE_HOST> en el YAML y crear la configuración de API
(Get-Content .\openapi2-run.yaml -Raw) -replace "<MANAGED_SERVICE_HOST>", $HOST_SERVICE |
  Set-Content .\openapi2-run.resolved.yaml -Encoding UTF8

gcloud api-gateway api-configs create $CONFIG_ID `
  --api=$API_ID `
  --openapi-spec=.\openapi2-run.resolved.yaml `
  --project=$PROJECT_ID


# C- crear el gatway  la service accoun se puede quitar para defaulr
$PROJECT_ID = "kn-co-aids-bienestar"
$API_ID     = "konecta-pulso-api"
$CONFIG_ID  = "konecta-pulso-cfg-v1"
$GATEWAY_ID = "konecta-pulso-gw"
$REGION     = "us-central1"

gcloud api-gateway gateways create $GATEWAY_ID `
  --api=$API_ID `
  --api-config=$CONFIG_ID `
  --location=$REGION `
  --service-account="automation@kn-co-aids-bienestar.iam.gserviceaccount.com" `
  --project=$PROJECT_ID





##### Esperar a que konecta-pulso-gw pase a ACTIVE y obtener su URL: o Actualizar



$PROJECT_ID = "kn-co-aids-bienestar"
$REGION     = "us-central1"

gcloud api-gateway gateways describe konecta-pulso-gw `
  --location=$REGION `
  --project=$PROJECT_ID `
  --format="table(state,defaultHostname)"


# D- Asignar roles/run.invoker hacia konecta-pulso (si es privado):

gcloud run services add-iam-policy-binding konecta-pulso `
  --region=$REGION `
  --member="serviceAccount:automation@kn-co-aids-bienestar.iam.gserviceaccount.com" `
  --role="roles/run.invoker" `
  --project=$PROJECT_ID

# D- Actualizar gatewayUrl en public/config.js y redesplegar Firebase Hosting:

$GATEWAY_HOST = gcloud api-gateway gateways describe konecta-pulso-gw `
  --location=$REGION `
  --project=$PROJECT_ID `
  --format="value(defaultHostname)"
$GATEWAY_URL = "https://$GATEWAY_HOST"

@"
window.__GESTION_HUMANA_CONFIG__ = {
  firebaseConfig: {
    apiKey: "AIzaSyA9Yq4In6co40Xd9zyG0XYZwmPX4q468OE",
    authDomain: "kn-co-aids-bienestar.firebaseapp.com",
    projectId: "kn-co-aids-bienestar",
    storageBucket: "kn-co-aids-bienestar.firebasestorage.app",
    messagingSenderId: "1006091871924",
    appId: "1:1006091871924:web:b3a810b6f3f71b3dc959e1"
  },
  gatewayUrl: "$GATEWAY_URL",
  dominioSintetico: "konecta.com",
  minutosInactividad: 30
};
"@ | Set-Content -Path .\public\config.js -Encoding UTF8


# DESPLEIGUE

.\firebase-tools-win.exe deploy --only hosting


## actualizacion

# si falla por cuenta de servicio Crea konecta-pulso-cfg-v2 con --backend-auth-service-account apuntando a automation@kn-co-aids-bienestar.iam.gserviceaccount.com:

$PROJECT_ID = "kn-co-aids-bienestar"
$API_ID     = "konecta-pulso-api"
$SA_BACKEND = "automation@kn-co-aids-bienestar.iam.gserviceaccount.com"

gcloud api-gateway api-configs create konecta-pulso-cfg-v2 `
  --api=$API_ID `
  --openapi-spec=.\openapi2-run.resolved.yaml `
  --backend-auth-service-account=$SA_BACKEND `
  --project=$PROJECT_ID

# 2: Actualiza konecta-pulso-gw para que use konecta-pulso-cfg-v2:

$PROJECT_ID = "kn-co-aids-bienestar"
$REGION     = "us-central1"

gcloud api-gateway gateways update konecta-pulso-gw `
  --api=konecta-pulso-api `
  --api-config=konecta-pulso-cfg-v2 `
  --location=$REGION `
  --project=$PROJECT_ID

.\firebase-tools-win.exe deploy --only hosting