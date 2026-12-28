#include <Arduino.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <WiFiManager.h>
#include <HTTPClient.h>
#include <HTTPUpdate.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <time.h>
#include "driver.h"   // Board/display pin definitions for Seeed_GFX
#include "TFT_eSPI.h" // Provided by Seeed_GFX (includes EPaper)

// --- Web App, OTA & Time Configuration ---
#define WEB_APP_URL         "https://sleep.morningheavy.com"
#define CURRENT_VERSION     "2.1.39"
#define GITHUB_VERSION_URL  "https://github.com/Booyaa67/morning-heavy/releases/download/latest/version.json"
#define GITHUB_FIRMWARE_URL "https://github.com/Booyaa67/morning-heavy/releases/download/latest/firmware.bin"

#define NTP_SERVER          "pool.ntp.org"
#define GMT_OFFSET_SEC      -18000 // EST (UTC-5)
#define DAYLIGHT_OFFSET     3600   // DST (+1h)

// --- Unique Hardware-Derived Pairing Code ---
String pairingCode = "000000"; // Generated from ESP32-S3 eFuse MAC on boot

// --- Active Schedule (Updated by KV Relay or On-Device Adjuster) ---
int targetBedHour   = 22;
int targetBedMin    = 30;
int targetWakeHour  = 6;
int targetWakeMin   = 15;

// --- Active Habit Toggles ---
bool includeCaffeine = true;
bool includeAlcohol  = true;
bool includeWorkout  = false;
bool includeNicotine = false;

// --- Hardware Button & Buzzer Pins ---
#define BTN_PHASE    3  // Green: Short = Mode/Next/Save, Hold 2s = Force KV Sync
#define BTN_SHUFFLE  5  // White 1: Shuffle (or -15m in Adjust mode)
#define BTN_READING  4  // White 2: Reading (or +15m in Adjust mode), Hold 2s = Adjust Time
#define BUZZER_PIN   45 // Built-in piezo buzzer

// --- Display Modes ---
enum ViewMode {
  MODE_EVENING,
  MODE_MORNING,
  MODE_SHUFFLE,
  MODE_READING,
  MODE_SET_WAKE,
  MODE_SET_BED
};
ViewMode currentMode = MODE_EVENING;

// --- Cognitive Shuffle Nouns ---
String NOUNS[] = {
  "Velvet cushion", "Pine needle", "Lighthouse", "Amber jar", "Morning dew",
  "Saddle stitch", "Willow bark", "Copper kettle", "River pebble", "Cedar box",
  "Folded linen", "Driftwood", "Clay teapot", "Fern leaf", "Mossy stone",
  "Canvas sail", "Warm wool", "Paper crane", "Silver coin", "Acorn cap"
};
const int NUM_NOUNS = sizeof(NOUNS) / sizeof(NOUNS[0]);
int currentNounIdx = (int)(esp_random() % NUM_NOUNS);

// --- Fallback Morning Reading ---
String readingText = "Start your morning with quiet stillness before checking screens. Let natural light, water, and movement set your pace for the day.";
String readingCite = "Morning Heavy - Quiet Hours";
String readingCatsJson = "[\"inspirational\",\"religion\",\"proverbs\",\"philosophy\"]";

// Debounce, Long-Press & Refresh Intervals
const unsigned long DEBOUNCE_MS      = 250;
const unsigned long LONG_PRESS_MS    = 2000;                      // 2 seconds
const unsigned long AUTO_REFRESH_MS  = 15UL * 60UL * 1000UL;      // 15 minutes
const unsigned long OTA_CHECK_MS     = 6UL * 60UL * 60UL * 1000UL; // 6 hours

unsigned long lastBtnTime        = 0;
unsigned long lastRefreshTime    = 0;
unsigned long lastOtaCheck       = 0;
unsigned long greenPressStart    = 0;
bool          greenLongHandled   = false;
unsigned long white2PressStart   = 0;
bool          white2LongHandled  = false;

EPaper tft;

// --- Instant Tactile Feedback ---
void beepClick(int durationMs = 35) {
  tone(BUZZER_PIN, 2200, durationMs);
}

void beepDouble() {
  tone(BUZZER_PIN, 2200, 50);
  delay(90);
  tone(BUZZER_PIN, 2600, 70);
}

// --- Helpers ---
String formatClock(int totalMins) {
  int t = ((totalMins % 1440) + 1440) % 1440;
  int hours = t / 60;
  int mins = t % 60;
  const char* period = (hours >= 12) ? "PM" : "AM";
  int h12 = hours % 12;
  if (h12 == 0) h12 = 12;
  char buf[16];
  snprintf(buf, sizeof(buf), "%d:%02d %s", h12, mins, period);
  return String(buf);
}

void shiftTime(int& hour, int& minute, int deltaMins) {
  int total = ((hour * 60 + minute + deltaMins) % 1440 + 1440) % 1440;
  hour   = total / 60;
  minute = total % 60;
}

String getFormattedNow() {
  struct tm ti;
  if (!getLocalTime(&ti)) return "--:--";
  return formatClock(ti.tm_hour * 60 + ti.tm_min);
}

bool parseHHMM(const String& s, int& hourOut, int& minOut) {
  int colon = s.indexOf(':');
  if (colon <= 0) return false;
  hourOut = s.substring(0, colon).toInt();
  minOut  = s.substring(colon + 1).toInt();
  return (hourOut >= 0 && hourOut < 24 && minOut >= 0 && minOut < 60);
}

// --- Cloudflare KV Relay Pull ---
bool pullScheduleFromRelay() {
  if (WiFi.status() != WL_CONNECTED) return false;

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  String endpoint = String(WEB_APP_URL) + "/api/relay/pull?code=" + pairingCode;
  http.begin(client, endpoint);
  http.setTimeout(8000);

  int code = http.GET();
  if (code != 200) {
    Serial.printf("Relay pull HTTP %d (no update)\n", code);
    http.end();
    return false;
  }

  String payload = http.getString();
  http.end();

  StaticJsonDocument<512> doc;
  if (deserializeJson(doc, payload)) {
    Serial.println("Relay JSON parse failed.");
    return false;
  }

  if (doc.containsKey("bed")) {
    parseHHMM(doc["bed"].as<String>(), targetBedHour, targetBedMin);
  } else if (doc.containsKey("sleep")) {
    parseHHMM(doc["sleep"].as<String>(), targetBedHour, targetBedMin);
  }
  if (doc.containsKey("wake")) {
    parseHHMM(doc["wake"].as<String>(), targetWakeHour, targetWakeMin);
  }
  if (doc.containsKey("caff")) includeCaffeine = doc["caff"].as<bool>();
  if (doc.containsKey("alc"))  includeAlcohol  = doc["alc"].as<bool>();
  if (doc.containsKey("work")) includeWorkout  = doc["work"].as<bool>();
  if (doc.containsKey("nic"))  includeNicotine = doc["nic"].as<bool>();
  if (doc.containsKey("readingCats")) {
    String out;
    serializeJson(doc["readingCats"], out);
    readingCatsJson = out;
  }

  Serial.printf("Relay updated schedule -> Bed %02d:%02d | Wake %02d:%02d\n",
                targetBedHour, targetBedMin, targetWakeHour, targetWakeMin);
  return true;
}

// --- Cloudflare KV Relay Push (Save On-Device Edits) ---
bool pushScheduleToRelay() {
  if (WiFi.status() != WL_CONNECTED) return false;

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  String endpoint = String(WEB_APP_URL) + "/api/relay/publish";
  http.begin(client, endpoint);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(8000);

  StaticJsonDocument<512> doc;
  doc["code"] = pairingCode;
  char bedBuf[6], wakeBuf[6];
  snprintf(bedBuf, sizeof(bedBuf), "%02d:%02d", targetBedHour, targetBedMin);
  snprintf(wakeBuf, sizeof(wakeBuf), "%02d:%02d", targetWakeHour, targetWakeMin);
  doc["bed"]  = bedBuf;
  doc["wake"] = wakeBuf;
  doc["caff"] = includeCaffeine;
  doc["alc"]  = includeAlcohol;
  doc["work"] = includeWorkout;
  doc["nic"]  = includeNicotine;

  String body;
  serializeJson(doc, body);

  int code = http.POST(body);
  http.end();

  if (code == 200) {
    Serial.printf("Relay push OK -> Bed %s | Wake %s\n", bedBuf, wakeBuf);
    return true;
  }
  Serial.printf("Relay push failed (HTTP %d)\n", code);
  return false;
}

// --- GitHub Releases Auto-OTA ---
void checkGitHubOTA() {
  if (WiFi.status() != WL_CONNECTED) return;

  Serial.println("Checking GitHub Releases for OTA update...");
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  http.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  http.begin(client, GITHUB_VERSION_URL);
  http.setTimeout(8000);

  int code = http.GET();
  if (code != 200) {
    Serial.printf("OTA version check failed (HTTP %d)\n", code);
    http.end();
    return;
  }

  String payload = http.getString();
  http.end();

  StaticJsonDocument<256> doc;
  if (deserializeJson(doc, payload)) {
    Serial.println("OTA version.json parse failed.");
    return;
  }

  String remoteVersion = doc["version"].as<String>();
  if (remoteVersion.length() == 0 || remoteVersion == String(CURRENT_VERSION)) {
    Serial.printf("Firmware is up to date (v%s).\n", CURRENT_VERSION);
    return;
  }

  Serial.printf("New firmware available: v%s -> v%s. Updating...\n", CURRENT_VERSION, remoteVersion.c_str());

  tft.fillScreen(TFT_WHITE);
  tft.setTextColor(TFT_BLACK, TFT_WHITE);
  tft.setTextSize(3);
  tft.setCursor(30, 180);
  tft.printf("Updating v%s -> v%s", CURRENT_VERSION, remoteVersion.c_str());
  tft.setTextSize(2);
  tft.setCursor(30, 230);
  tft.print("Please keep power connected...");
  tft.update();

  WiFiClientSecure otaClient;
  otaClient.setInsecure();
  httpUpdate.setFollowRedirects(HTTPC_STRICT_FOLLOW_REDIRECTS);
  t_httpUpdate_return ret = httpUpdate.update(otaClient, GITHUB_FIRMWARE_URL);

  switch (ret) {
    case HTTP_UPDATE_FAILED:
      Serial.printf("OTA failed (%d): %s\n", httpUpdate.getLastError(), httpUpdate.getLastErrorString().c_str());
      break;
    case HTTP_UPDATE_NO_UPDATES:
      Serial.println("OTA: No updates.");
      break;
    case HTTP_UPDATE_OK:
      Serial.println("OTA OK! Rebooting...");
      ESP.restart();
      break;
  }
}

void fetchShuffleWords() {
  if (WiFi.status() != WL_CONNECTED) return;

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  String endpoint = String(WEB_APP_URL) + "/api/shuffle-words";
  http.begin(client, endpoint);
  http.setTimeout(8000);

  if (http.GET() == 200) {
    String payload = http.getString();
    StaticJsonDocument<2048> doc;
    if (!deserializeJson(doc, payload)) {
      JsonArray words = doc["words"];
      for (int i = 0; i < NUM_NOUNS && i < (int)words.size(); i++) {
        NOUNS[i] = words[i].as<String>();
      }
      currentNounIdx = (int)(esp_random() % NUM_NOUNS);
      Serial.println("Fetched daily Cognitive Shuffle word set.");
    }
  }
  http.end();
}


// --- Daily Bitmap Art Screen Saver ---
#define ART_W 240
#define ART_H 120
#define ART_BYTES ((ART_W * ART_H) / 8)
#define SCREENSAVER_TIMEOUT_MS (5UL * 60UL * 1000UL)

uint8_t dailyArtBuf[ART_BYTES];
bool hasDailyArt = false;
String artDiag = "not run";
String weatherLine = "";
String sunLine = "";
int weatherTemp = -999;
int weatherHigh = -999;
int weatherLow = -999;
String weatherCity = "";
String weatherCond = "";
String weatherSunrise = "";
String weatherSunset = "";
String weatherDate = "";
String botmTitle = "";
int botmTotalWeeks = 4;
int botmActiveWeek = 0;
String botmNextRelease = "";
String metaDiag = "";
String botmText = "";
String botmWeekLabel = "";
int botmPage = 0;
int botmTotalPages = 1;
int botmLoadedWeek = -1;
const int BOTM_CHARS_PER_PAGE = 420;
const int BOTM_MAX_PAGES = 64;
int botmPageStarts[BOTM_MAX_PAGES];
int botmPageEnds[BOTM_MAX_PAGES];

void buildBotmPages() {
  botmTotalPages = 0;
  int len = botmText.length();
  int pos = 0;
  while (pos < len && botmTotalPages < BOTM_MAX_PAGES) {
    while (pos < len && botmText[pos] == ' ') pos++;
    if (pos >= len) break;
    int end = pos + BOTM_CHARS_PER_PAGE;
    if (end >= len) {
      end = len;
    } else {
      // Snap back to last space so words are never cut in half
      int lastSpace = botmText.lastIndexOf(' ', end);
      if (lastSpace > pos) end = lastSpace;
    }
    botmPageStarts[botmTotalPages] = pos;
    botmPageEnds[botmTotalPages] = end;
    botmTotalPages++;
    pos = end;
  }
  if (botmTotalPages < 1) {
    botmPageStarts[0] = 0;
    botmPageEnds[0] = 0;
    botmTotalPages = 1;
  }
}
String liveQuoteText = "";
String liveQuoteCite = "";
bool inScreenSaver = false;
unsigned long lastActivityMs = 0;


void drawWeatherIcon(int cx, int cy, const String& cond) {
  String c = cond;
  c.toLowerCase();
  // Base cloud helper positions
  if (c.indexOf("thunder") >= 0 || c.indexOf("storm") >= 0) {
    tft.fillCircle(cx - 8, cy - 2, 7, TFT_BLACK);
    tft.fillCircle(cx + 2, cy - 6, 9, TFT_BLACK);
    tft.fillCircle(cx + 12, cy - 2, 6, TFT_BLACK);
    tft.fillRect(cx - 10, cy - 2, 22, 7, TFT_BLACK);
    tft.drawLine(cx + 2, cy + 7, cx - 3, cy + 15, TFT_BLACK);
    tft.drawLine(cx - 3, cy + 15, cx + 3, cy + 15, TFT_BLACK);
    tft.drawLine(cx + 3, cy + 15, cx - 1, cy + 23, TFT_BLACK);
  } else if (c.indexOf("rain") >= 0 || c.indexOf("drizzle") >= 0 || c.indexOf("shower") >= 0) {
    tft.fillCircle(cx - 8, cy - 4, 7, TFT_BLACK);
    tft.fillCircle(cx + 2, cy - 8, 9, TFT_BLACK);
    tft.fillCircle(cx + 12, cy - 4, 6, TFT_BLACK);
    tft.fillRect(cx - 10, cy - 4, 22, 7, TFT_BLACK);
    // Rain drops
    for (int i = -1; i <= 1; i++) {
      int dx = cx + i * 9;
      tft.drawLine(dx, cy + 8, dx - 3, cy + 16, TFT_BLACK);
      tft.drawLine(dx + 1, cy + 8, dx - 2, cy + 16, TFT_BLACK);
    }
  } else if (c.indexOf("snow") >= 0) {
    tft.fillCircle(cx - 8, cy - 4, 7, TFT_BLACK);
    tft.fillCircle(cx + 2, cy - 8, 9, TFT_BLACK);
    tft.fillCircle(cx + 12, cy - 4, 6, TFT_BLACK);
    tft.fillRect(cx - 10, cy - 4, 22, 7, TFT_BLACK);
    tft.fillCircle(cx - 8, cy + 11, 2, TFT_BLACK);
    tft.fillCircle(cx + 2, cy + 15, 2, TFT_BLACK);
    tft.fillCircle(cx + 11, cy + 10, 2, TFT_BLACK);
  } else if (c.indexOf("fog") >= 0) {
    for (int r = 0; r < 3; r++) {
      int y = cy - 6 + r * 7;
      tft.fillRoundRect(cx - 16, y, 32, 3, 1, TFT_BLACK);
    }
  } else if (c.indexOf("partly") >= 0 || c.indexOf("mainly") >= 0) {
    // Sun behind cloud
    tft.drawCircle(cx - 8, cy - 6, 8, TFT_BLACK);
    tft.drawLine(cx - 8, cy - 18, cx - 8, cy - 15, TFT_BLACK);
    tft.drawLine(cx - 20, cy - 6, cx - 17, cy - 6, TFT_BLACK);
    tft.drawLine(cx - 16, cy - 14, cx - 14, cy - 12, TFT_BLACK);
    tft.fillCircle(cx - 2, cy + 2, 7, TFT_BLACK);
    tft.fillCircle(cx + 7, cy - 1, 9, TFT_BLACK);
    tft.fillCircle(cx + 15, cy + 3, 6, TFT_BLACK);
    tft.fillRect(cx - 4, cy + 2, 19, 7, TFT_BLACK);
  } else if (c.indexOf("cloud") >= 0 || c.indexOf("overcast") >= 0) {
    tft.fillCircle(cx - 8, cy, 8, TFT_BLACK);
    tft.fillCircle(cx + 2, cy - 5, 10, TFT_BLACK);
    tft.fillCircle(cx + 13, cy + 1, 7, TFT_BLACK);
    tft.fillRect(cx - 10, cy, 23, 8, TFT_BLACK);
  } else {
    // Clear / Sun
    tft.drawCircle(cx, cy, 10, TFT_BLACK);
    tft.drawCircle(cx, cy, 9, TFT_BLACK);
    for (int a = 0; a < 8; a++) {
      float ang = a * 0.785398;
      int x1 = cx + (int)(cos(ang) * 14);
      int y1 = cy + (int)(sin(ang) * 14);
      int x2 = cx + (int)(cos(ang) * 19);
      int y2 = cy + (int)(sin(ang) * 19);
      tft.drawLine(x1, y1, x2, y2, TFT_BLACK);
    }
  }
}

void drawSunHorizonIcon(int cx, int cy) {
  tft.drawFastHLine(cx - 14, cy + 6, 28, TFT_BLACK);
  tft.fillCircle(cx, cy + 5, 6, TFT_BLACK);
  tft.fillRect(cx - 8, cy + 7, 16, 6, TFT_WHITE);
  tft.drawLine(cx, cy - 6, cx, cy - 3, TFT_BLACK);
  tft.drawLine(cx - 9, cy - 2, cx - 7, cy, TFT_BLACK);
  tft.drawLine(cx + 9, cy - 2, cx + 7, cy, TFT_BLACK);
}

void fetchScreenSaverMeta() {
  if (WiFi.status() != WL_CONNECTED) { metaDiag = "no wifi"; return; }
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(8000);
  if (!http.begin(client, "https://sleep.morningheavy.com/api/screensaver-meta?t=" + String(millis()))) return;
  int httpCode = http.GET();
  if (httpCode != 200) { metaDiag = "http " + String(httpCode); }
  if (httpCode == 200) {
    metaDiag = "ok";
    JsonDocument doc;
    if (!deserializeJson(doc, http.getString())) {
      JsonObject w = doc["weather"];
      if (!w["temp"].isNull()) {
        weatherTemp = w["temp"].as<int>();
        weatherHigh = w["high"].as<int>();
        weatherLow = w["low"].as<int>();
        weatherCity = w["city"].as<String>();
        weatherCond = w["cond"].as<String>();
        weatherLine = (weatherCity.length() > 0 ? weatherCity + "  " : "")
                    + String(weatherTemp) + "F " + weatherCond
                    + "  H:" + String(weatherHigh) + " L:" + String(weatherLow);
      }
      weatherSunrise = w["sunrise"].as<String>();
      weatherSunset = w["sunset"].as<String>();
      weatherDate = w["dateLabel"].as<String>();
      if (weatherSunrise.length() > 0 && weatherSunset.length() > 0) {
        sunLine = weatherSunrise + " - " + weatherSunset;
      }
      JsonObject b = doc["botm"];
      if (!b.isNull()) {
        botmTitle = b["title"].as<String>();
        botmTotalWeeks = b["totalWeeks"].as<int>();
        if (botmTotalWeeks <= 0) botmTotalWeeks = 4;
        botmActiveWeek = b["activeWeek"].as<int>();
        botmNextRelease = b["nextReleaseDate"].as<String>();
      }
      JsonObject q = doc["quote"];
      if (!q.isNull()) {
        String qt = q["text"].as<String>();
        String qc = q["cite"].as<String>();
        if (qt.length() > 0) liveQuoteText = qt;
        if (qc.length() > 0) liveQuoteCite = qc;
      }
    }
  }
  http.end();
}

void fetchDailyArt() {
  if (WiFi.status() != WL_CONNECTED) {
    artDiag = "no wifi";
    return;
  }
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(10000);
  if (!http.begin(client, "https://sleep.morningheavy.com/api/daily-art?t=" + String(millis()))) {
    artDiag = "begin fail";
    return;
  }
  int code = http.GET();
  int len = http.getSize();
  if (code != 200) {
    artDiag = "http=" + String(code);
    http.end();
    return;
  }
  WiFiClient* stream = http.getStreamPtr();
  memset(dailyArtBuf, 0, ART_BYTES);
  size_t totalRead = 0;
  unsigned long startMs = millis();
  while (totalRead < ART_BYTES && (millis() - startMs) < 8000) {
    int avail = stream->available();
    if (avail > 0) {
      size_t toRead = min((size_t)avail, (size_t)(ART_BYTES - totalRead));
      size_t got = stream->readBytes(dailyArtBuf + totalRead, toRead);
      totalRead += got;
      startMs = millis();
    } else if (!http.connected()) {
      break;
    } else {
      delay(10);
    }
  }
  hasDailyArt = (totalRead == ART_BYTES);
  artDiag = "http=" + String(code) + " len=" + String(len) + " got=" + String(totalRead);
  http.end();
}


void fetchBotmWeek() {
  if (WiFi.status() != WL_CONNECTED) return;
  WiFiClientSecure client;
  client.setInsecure();
  HTTPClient http;
  http.setTimeout(10000);
  if (!http.begin(client, "https://sleep.morningheavy.com/api/botm?t=" + String(millis()))) return;
  if (http.GET() == 200) {
    JsonDocument doc;
    if (!deserializeJson(doc, http.getString())) {
      String title = doc["title"].as<String>();
      JsonArray weeks = doc["weeks"];
      int targetWeek = (botmActiveWeek > 0) ? botmActiveWeek : 1;
      for (JsonObject w : weeks) {
        if (w["week"].as<int>() == targetWeek) {
          botmText = w["text"].as<String>();
          botmText.replace("\n\n", " ");
          botmText.replace("\n", " ");
          botmWeekLabel = title + "  |  Week " + String(targetWeek);
          buildBotmPages();
          if (botmLoadedWeek != targetWeek) {
            botmPage = 0;
            botmLoadedWeek = targetWeek;
          } else if (botmPage >= botmTotalPages) {
            botmPage = 0;
          }
          break;
        }
      }
    }
  }
  http.end();
}

void fetchMorningReading() {
  if (WiFi.status() != WL_CONNECTED) return;

  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  String endpoint = String(WEB_APP_URL) + "/api/morning-reading";
  http.begin(client, endpoint);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(8000);

  int code = http.POST("{\"categories\":" + readingCatsJson + "}");
  if (code == 200) {
    String payload = http.getString();
    StaticJsonDocument<2048> doc;
    if (!deserializeJson(doc, payload)) {
      JsonArray quotes = doc["quotes"];
      if (quotes.size() > 0) {
        int qIdx = esp_random() % quotes.size();
        readingText = quotes[qIdx]["text"].as<String>();
        readingCite = quotes[qIdx]["cite"].as<String>();
        liveQuoteText = readingText;
        liveQuoteCite = readingCite;
        Serial.println("Fetched live morning reading from Cloudflare Worker.");
      }
    }
  } else {
    Serial.printf("Reading fetch failed (HTTP %d), using fallback.\n", code);
  }
  http.end();
}

void drawWordWrapped(const String& text, int x, int y, int maxWidth, int lineHeight, int textSize) {
  tft.setTextSize(textSize);
  int charW = 6 * textSize;
  int maxChars = maxWidth / charW;
  int cursorY = y;
  int start = 0;
  int len = text.length();

  while (start < len && cursorY < 390) {
    int end = start + maxChars;
    if (end >= len) {
      tft.setCursor(x, cursorY);
      tft.print(text.substring(start));
      break;
    }
    int spacePos = text.lastIndexOf(' ', end);
    if (spacePos <= start) spacePos = end;
    tft.setCursor(x, cursorY);
    tft.print(text.substring(start, spacePos));
    start = spacePos + 1;
    cursorY += lineHeight;
  }
}

#define BAT_ADC_PIN 1  // Update if your E1001 board revision uses a different ADC pin

int readBatteryPercent() {
  uint32_t mv = analogReadMilliVolts(BAT_ADC_PIN) * 2; // 2:1 divider
  if (mv < 3300) return 0;
  if (mv > 4200) return 100;
  return (int)((mv - 3300) * 100 / 900);
}

void drawHeader(const String& subtitle) {
  tft.fillScreen(TFT_WHITE);
  tft.setTextColor(TFT_BLACK, TFT_WHITE);
  tft.setTextSize(3);
  tft.setCursor(25, 20);
  tft.print("Morning Heavy");
  tft.setTextSize(2);
  tft.setCursor(25, 52);
  tft.print(subtitle);
  tft.setCursor(640, 26);
  tft.print(getFormattedNow());
  tft.setCursor(640, 52);
  if (WiFi.status() != WL_CONNECTED) {
    tft.print("No WiFi");
  }
  tft.drawLine(25, 76, 775, 76, TFT_BLACK);
}

void drawFooter(const char* statusMsg, const char* hintLine = "W1: Shuffle | W2: Read (Hold: Set Time) | Green: Mode (Hold: Sync)") {
  tft.drawLine(25, 405, 775, 405, TFT_BLACK);
  tft.setTextSize(1);
  tft.setCursor(25, 420);
  tft.print(hintLine);
  tft.setTextSize(2);
  tft.setCursor(25, 442);
  tft.printf("%s  |  v%s  |  Code %s", statusMsg, CURRENT_VERSION, pairingCode.c_str());
  tft.update();
}

void drawRow(int y, const char* title, const char* sub, const String& timeStr) {
  tft.setTextSize(2);
  tft.setCursor(30, y);
  tft.print(title);
  tft.setCursor(30, y + 22);
  tft.setTextSize(1);
  tft.print(sub);
  tft.setTextSize(2);
  tft.setCursor(650, y + 4);
  tft.print(timeStr);
  tft.drawLine(30, y + 36, 770, y + 36, TFT_BLACK);
}


void showStatusOverlay(const char* msg) {
  tft.fillRect(20, 12, 760, 44, TFT_BLACK);
  tft.setTextColor(TFT_WHITE, TFT_BLACK);
  tft.setTextSize(2);
  tft.setCursor(36, 26);
  tft.print(msg);
  tft.setTextColor(TFT_BLACK, TFT_WHITE);
  tft.display();
}

void drawScreenSaver() {
  tft.fillScreen(TFT_WHITE);
  tft.setTextColor(TFT_BLACK, TFT_WHITE);

  if (artDiag == "not run") {
    fetchDailyArt();
    fetchScreenSaverMeta();
  }
  // Prominent weather header with iconography
  tft.setTextColor(TFT_BLACK, TFT_WHITE);
  if (weatherTemp != -999) {
    drawWeatherIcon(64, 44, weatherCond);
    tft.setTextSize(4);
    tft.setCursor(102, 26);
    tft.printf("%dF", weatherTemp);

    tft.setTextSize(2);
    tft.setCursor(205, 24);
    tft.print(weatherCond);

    tft.setTextSize(1);
    tft.setCursor(205, 48);
    if (weatherCity.length() > 0) {
      tft.print(weatherCity + "  |  ");
    }
    tft.printf("H:%dF  L:%dF", weatherHigh, weatherLow);
  }
  if (weatherDate.length() > 0) {
    tft.setTextSize(2);
    tft.setCursor(520, 22);
    tft.print(weatherDate);
  }
  if (sunLine.length() > 0) {
    drawSunHorizonIcon(536, 52);
    tft.setTextSize(1);
    tft.setCursor(560, 50);
    tft.print(sunLine);
  }
  tft.drawFastHLine(40, 76, 720, TFT_BLACK);

  int ax = (800 - ART_W) / 2;
  if (hasDailyArt) {
    int artY = 98;
    tft.drawBitmap(ax, artY, dailyArtBuf, ART_W, ART_H, TFT_BLACK);
    tft.drawFastHLine(ax - 24, artY + ART_H + 14, ART_W + 48, TFT_BLACK);
  }

  tft.setTextSize(2);
  String qt = liveQuoteText.length() > 0 ? liveQuoteText : readingText;
  drawWordWrapped("\"" + qt + "\"", 80, 240, 640, 32, 2);

  tft.setTextSize(1);
  tft.setCursor(80, 385);
  String qc = liveQuoteCite.length() > 0 ? liveQuoteCite : readingCite;
  tft.print("- " + qc);

  if (botmTitle.length() == 0 && metaDiag.length() > 0) {
    tft.drawFastHLine(40, 424, 720, TFT_BLACK);
    tft.setTextSize(1);
    tft.setCursor(40, 438);
    tft.print("BOOK CLUB: waiting (" + metaDiag + ")");
  } else if (botmTitle.length() > 0) {
    tft.drawFastHLine(40, 424, 720, TFT_BLACK);
    tft.setTextSize(1);
    tft.setCursor(40, 438);
    String label = "BOOK CLUB: " + botmTitle;
    if (botmActiveWeek > 0) {
      label += "  |  Week " + String(botmActiveWeek) + " of " + String(botmTotalWeeks);
    } else if (botmNextRelease.length() > 0) {
      label += "  |  Starts " + botmNextRelease;
    }
    tft.print(label);

    // 4-segment progress bar on the right
    int segW = 28;
    int segH = 8;
    int segGap = 6;
    int totalW = botmTotalWeeks * segW + (botmTotalWeeks - 1) * segGap;
    int startX = 760 - totalW;
    int segY = 438;
    for (int i = 0; i < botmTotalWeeks; i++) {
      int sx = startX + i * (segW + segGap);
      if (i < botmActiveWeek) {
        tft.fillRect(sx, segY, segW, segH, TFT_BLACK);
      } else {
        tft.drawRect(sx, segY, segW, segH, TFT_BLACK);
      }
    }
  }

  tft.update();
  inScreenSaver = true;
}

void renderScreen() {
  int bedMin  = targetBedHour * 60 + targetBedMin;
  int wakeMin = targetWakeHour * 60 + targetWakeMin;

  if (currentMode == MODE_EVENING) {
    drawHeader("Evening Wind-Down (Target Bed: " + formatClock(bedMin) + ")");
    int y = 90;
    if (includeCaffeine) {
      drawRow(y, "Caffeine Cutoff", "-10h • Protect slow-wave deep sleep", formatClock(bedMin - 600));
      y += 45;
    }
    if (includeAlcohol) {
      drawRow(y, "Last Drink", "-4h • Allow liver clearance before bed", formatClock(bedMin - 240));
      y += 45;
    }
    drawRow(y, "Final Meal", "-3.5h • Allow core temp to drop", formatClock(bedMin - 210));
    y += 45;
    if (includeWorkout) {
      drawRow(y, "Finish Intense Exercise", "-3h • Cool down before bed", formatClock(bedMin - 180));
      y += 45;
    }
    if (includeNicotine) {
      drawRow(y, "Nicotine Cutoff", "-3h • Prevent REM disruption", formatClock(bedMin - 180));
      y += 45;
    }
    drawRow(y, "Taper Fluids", "-2h • Prevent night awakenings", formatClock(bedMin - 120));
    y += 45;
    drawRow(y, "Dim Lights & Screens", "-1.5h • Cue melatonin release", formatClock(bedMin - 90));
    y += 45;
    drawRow(y, "Lights Out", "Target sleep onset", formatClock(bedMin));
    drawFooter("Evening Protocol");

  } else if (currentMode == MODE_MORNING) {
    drawHeader("Morning Anchors (Target Wake: " + formatClock(wakeMin) + ")");
    int y = 100;
    drawRow(y, "Sunlight & Water", "+10m • 16 oz water & 10-15m outdoor light", formatClock(wakeMin + 10));
    y += 65;
    drawRow(y, "Morning Movement", "+25m • 10-20m brisk walk, mobility, or cold rinse", formatClock(wakeMin + 25));
    y += 65;
    drawRow(y, "Phone Buffer Ends", "+45m • Safe window for screens", formatClock(wakeMin + 45));
    y += 65;
    if (includeCaffeine) {
      drawRow(y, "Caffeine & Protein Meal", "+90m • Coffee + 30g protein", formatClock(wakeMin + 90));
    } else {
      drawRow(y, "Protein Breakfast", "+60m • 30g protein metabolic anchor", formatClock(wakeMin + 60));
    }
    drawFooter("Morning Anchors");

  } else if (currentMode == MODE_SHUFFLE) {
    drawHeader("Cognitive Shuffle (Serial Diverse Imaging)");
    tft.drawRect(80, 130, 640, 210, TFT_BLACK);
    tft.setTextSize(4);
    String noun = String(NOUNS[currentNounIdx]);
    int textWidth = noun.length() * 24;
    int centerX = (800 - textWidth) / 2;
    if (centerX < 90) centerX = 90;
    tft.setCursor(centerX, 210);
    tft.print(noun);

    tft.setTextSize(2);
    tft.setCursor(160, 360);
    tft.print("Visualize this object for 5s, then press White 1");
    drawFooter("Cognitive Shuffle");

  } else if (currentMode == MODE_READING) {
    if (botmText.length() > 0) {
      drawHeader("Book Club: " + botmWeekLabel);
      int startIdx = botmPageStarts[botmPage];
      int endIdx = botmPageEnds[botmPage];
      String pageSlice = botmText.substring(startIdx, endIdx);
      drawWordWrapped(pageSlice, 40, 100, 720, 28, 2);
      // Reading progress bar right above footer line
      int pct = ((botmPage + 1) * 100) / botmTotalPages;
      tft.drawRect(40, 386, 620, 10, TFT_BLACK);
      int fillW = ((botmPage + 1) * 616) / botmTotalPages;
      if (fillW > 0) tft.fillRect(42, 388, fillW, 6, TFT_BLACK);
      tft.setTextSize(1);
      tft.setCursor(672, 387);
      tft.print(String(pct) + "%");
      String fStatus = "Page " + String(botmPage + 1) + " of " + String(botmTotalPages);
      drawFooter(fStatus.c_str(), "W1: Prev  |  W2: Next (Hold: Set Time)  |  Green: Back");
    } else {
      drawHeader("Morning Quiet-Hours Reading (Screen-Free)");
      drawWordWrapped("\"" + readingText + "\"", 40, 115, 720, 32, 2);
      tft.setTextSize(2);
      tft.setCursor(40, 360);
      String qc = liveQuoteCite.length() > 0 ? liveQuoteCite : readingCite;
      tft.print("- " + qc);
      drawFooter("Live Reading Ready");
    }

  } else if (currentMode == MODE_SET_WAKE) {
    drawHeader("Adjust Target Wake Time");
    tft.drawRect(140, 130, 520, 180, TFT_BLACK);
    tft.setTextSize(6);
    String wStr = formatClock(wakeMin);
    int wX = (800 - (int)(wStr.length() * 36)) / 2;
    tft.setCursor(wX, 195);
    tft.print(wStr);

    tft.setTextSize(2);
    tft.setCursor(185, 345);
    tft.print("W1: -15m   |   W2: +15m   |   Green: Next");
    drawFooter("Set Wake Time", "Green: Switch to Adjust Bedtime  |  White 1: -15 min  |  White 2: +15 min");

  } else if (currentMode == MODE_SET_BED) {
    drawHeader("Adjust Target Bedtime");
    tft.drawRect(140, 130, 520, 180, TFT_BLACK);
    tft.setTextSize(6);
    String bStr = formatClock(bedMin);
    int bX = (800 - (int)(bStr.length() * 36)) / 2;
    tft.setCursor(bX, 195);
    tft.print(bStr);

    tft.setTextSize(2);
    tft.setCursor(185, 345);
    tft.print("W1: -15m   |   W2: +15m   |   Green: Save");
    drawFooter("Set Bedtime", "Green: Save & Exit to Schedule  |  White 1: -15 min  |  White 2: +15 min");
  }
}

void setupOTA() {
  ArduinoOTA.setHostname("reterminal-e1001");
  ArduinoOTA.onStart([]() { Serial.println("OTA starting..."); });
  ArduinoOTA.onEnd([]() { Serial.println("\nOTA complete!"); });
  ArduinoOTA.onError([](ota_error_t error) { Serial.printf("OTA Error[%u]\n", error); });
  ArduinoOTA.begin();
  Serial.println("OTA ready at reterminal-e1001.local");
}

void setup() {
  Serial.begin(115200);
  delay(2000);

  // Derive permanent 4-digit pairing code from ESP32-S3 factory MAC ID
  uint64_t chipId = ESP.getEfuseMac();
  int uniqueNum = (int)(chipId % 1000000);
  char codeBuf[7];
  snprintf(codeBuf, sizeof(codeBuf), "%06d", uniqueNum);
  pairingCode = String(codeBuf);

  Serial.printf("\nMorning Heavy Circadian Companion v%s booting...\n", CURRENT_VERSION);
  Serial.printf("Unique device pairing code: %s\n", pairingCode.c_str());

  pinMode(BTN_PHASE, INPUT_PULLUP);
  pinMode(BTN_SHUFFLE, INPUT_PULLUP);
  pinMode(BTN_READING, INPUT_PULLUP);
  pinMode(BUZZER_PIN, OUTPUT);

  tft.begin();
  tft.setRotation(0);
  tft.fillScreen(TFT_WHITE);
  tft.setTextColor(TFT_BLACK, TFT_WHITE);
  tft.setTextSize(2);
  tft.setCursor(30, 30);
  tft.println("Connecting to WiFi...");
  tft.update();

  WiFiManager wm;
  wm.setConfigPortalTimeout(180);
  wm.setAPCallback([](WiFiManager *myWM) {
    tft.fillScreen(TFT_WHITE);
    tft.setTextColor(TFT_BLACK, TFT_WHITE);
    tft.setTextSize(3);
    tft.setCursor(30, 40);
    tft.println("Wi-Fi Setup Mode");
    tft.setTextSize(2);
    tft.setCursor(30, 110);
    tft.println("1. On your phone, connect to Wi-Fi:");
    tft.setTextSize(3);
    tft.setCursor(50, 150);
    tft.println("SleepCoach-Setup");
    tft.setTextSize(2);
    tft.setCursor(30, 210);
    tft.println("2. Open your browser to:");
    tft.setTextSize(3);
    tft.setCursor(50, 250);
    tft.println("http://192.168.4.1");
    tft.setTextSize(2);
    tft.setCursor(30, 310);
    tft.println("3. Choose your Wi-Fi & enter password.");
    tft.setCursor(30, 360);
    tft.println("(Portal stays open for 3 minutes)");
    tft.update();
  });
  if (wm.autoConnect("SleepCoach-Setup")) {
    Serial.printf("Connected! IP: %s\n", WiFi.localIP().toString().c_str());
    configTime(GMT_OFFSET_SEC, DAYLIGHT_OFFSET, NTP_SERVER);
    delay(1500);
    setupOTA();
    checkGitHubOTA();
    pullScheduleFromRelay();
  }

  lastRefreshTime = millis();
  lastOtaCheck    = millis();
  renderScreen();
}

void loop() {
  ArduinoOTA.handle();

  unsigned long nowMs = millis();

  // --- Screen saver: wake on any button press, enter after 5 min idle ---
  if (lastActivityMs == 0) lastActivityMs = nowMs;
  bool greenDown  = (digitalRead(BTN_PHASE) == LOW);
  bool white2Down = (digitalRead(BTN_READING) == LOW);
  if (greenDown && white2Down && !inScreenSaver) {
    lastActivityMs = nowMs;
    beepClick();
    drawScreenSaver();
    // Wait until both buttons are released so releasing them does not wake or trigger Reading
    while (digitalRead(BTN_PHASE) == LOW || digitalRead(BTN_READING) == LOW) {
      delay(20);
    }
    greenPressStart = 0;
    white2PressStart = 0;
    lastBtnTime = millis();
    delay(150);
    return;
  }
  bool anyBtnDown = greenDown || white2Down;
  if (anyBtnDown) {
    lastActivityMs = nowMs;
    if (inScreenSaver) {
      inScreenSaver = false;
      beepClick();
      lastRefreshTime = nowMs;
      renderScreen();
    }
  } else if (!inScreenSaver && (nowMs - lastActivityMs >= SCREENSAVER_TIMEOUT_MS)) {
    drawScreenSaver();
    return;
  }

  // --- Green button: Short = Mode/Next/Save, Hold 2s = Force KV sync ---
  if (digitalRead(BTN_PHASE) == LOW) {
    if (greenPressStart == 0) {
      greenPressStart  = nowMs;
      greenLongHandled = false;
    } else if (!greenLongHandled && (nowMs - greenPressStart >= LONG_PRESS_MS)) {
      greenLongHandled = true;
      beepDouble();
      showStatusOverlay("Syncing schedule, quote & art...");
      Serial.println("Long press Green: forcing KV relay sync...");
      pullScheduleFromRelay();
      fetchScreenSaverMeta();
      fetchMorningReading();
      fetchDailyArt();
      beepDouble();
      showStatusOverlay("Sync complete! Updating screen...");
      lastRefreshTime = nowMs;
      renderScreen();
    }
  } else {
    if (greenPressStart > 0) {
      if (!greenLongHandled && (nowMs - lastBtnTime > DEBOUNCE_MS)) {
        beepClick();
        lastBtnTime = nowMs;
        if (currentMode == MODE_SET_WAKE) {
          currentMode = MODE_SET_BED;
        } else if (currentMode == MODE_SET_BED) {
          if (pushScheduleToRelay()) {
            beepDouble();
          }
          currentMode = MODE_MORNING; // Save & show recalculated anchors
        } else {
          currentMode = (currentMode == MODE_EVENING) ? MODE_MORNING : MODE_EVENING;
        }
        lastRefreshTime = nowMs;
        renderScreen();
      }
      greenPressStart  = 0;
      greenLongHandled = false;
    }
  }

  // --- White 2 button: Hold 2s = Enter Adjust Time mode, Short = +15m (in Adjust) or Reading ---
  if (digitalRead(BTN_READING) == LOW) {
    if (white2PressStart == 0) {
      white2PressStart  = nowMs;
      white2LongHandled = false;
    } else if (!white2LongHandled && (nowMs - white2PressStart >= LONG_PRESS_MS)) {
      white2LongHandled = true;
      beepDouble();
      currentMode = MODE_SET_WAKE;
      Serial.println("Long press White 2: entering Adjust Time mode...");
      lastRefreshTime = nowMs;
      renderScreen();
    }
  } else {
    if (white2PressStart > 0) {
      if (!white2LongHandled && (nowMs - lastBtnTime > DEBOUNCE_MS)) {
        beepClick();
        lastBtnTime = nowMs;
        if (currentMode == MODE_SET_WAKE) {
          shiftTime(targetWakeHour, targetWakeMin, 15);
        } else if (currentMode == MODE_SET_BED) {
          shiftTime(targetBedHour, targetBedMin, 15);
        } else if (currentMode == MODE_READING && botmText.length() > 0) {
          if (botmPage < botmTotalPages - 1) botmPage++;
        } else {
          currentMode = MODE_READING;
          int targetWeek = (botmActiveWeek > 0) ? botmActiveWeek : 1;
          if (botmText.length() == 0 || botmLoadedWeek != targetWeek) {
            fetchBotmWeek();
          }
          fetchMorningReading();
  fetchDailyArt();
  fetchShuffleWords();
        }
        lastRefreshTime = nowMs;
        renderScreen();
      }
      white2PressStart  = 0;
      white2LongHandled = false;
    }
  }

  // --- White 1 button: -15m (in Adjust) or Next Cognitive Shuffle noun ---
  if (nowMs - lastBtnTime > DEBOUNCE_MS) {
    if (digitalRead(BTN_SHUFFLE) == LOW) {
      beepClick();
      lastBtnTime = nowMs;
      if (currentMode == MODE_SET_WAKE) {
        shiftTime(targetWakeHour, targetWakeMin, -15);
      } else if (currentMode == MODE_SET_BED) {
        shiftTime(targetBedHour, targetBedMin, -15);
      } else if (currentMode == MODE_READING && botmText.length() > 0) {
        if (botmPage > 0) botmPage--;
      } else {
        currentMode = MODE_SHUFFLE;
        currentNounIdx = (currentNounIdx + 1) % NUM_NOUNS;
        Serial.printf("Cognitive Shuffle -> %s\n", NOUNS[currentNounIdx]);
      }
      lastRefreshTime = nowMs;
      renderScreen();
    }
  }

  // --- Auto-refresh KV relay only when not actively adjusting times ---
  if (currentMode != MODE_SET_WAKE && currentMode != MODE_SET_BED) {
    if (!inScreenSaver && (nowMs - lastRefreshTime >= AUTO_REFRESH_MS)) {
      lastRefreshTime = nowMs;
      pullScheduleFromRelay();
      renderScreen();
    }
  }

  if (nowMs - lastOtaCheck >= OTA_CHECK_MS) {
    lastOtaCheck = nowMs;
    checkGitHubOTA();
  }

  delay(20);
}