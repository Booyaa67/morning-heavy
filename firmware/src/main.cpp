#include <Arduino.h>
#include <WiFi.h>
#include <WiFiManager.h>
#include <HTTPClient.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <time.h>
#include "driver.h"   // Board/display pin definitions for Seeed_GFX
#include "TFT_eSPI.h" // Provided by Seeed_GFX (includes EPaper)

// --- Web App & Time Configuration ---
#define WEB_APP_URL       "https://sleep.morningheavy.com"
#define CURRENT_VERSION   "2.0.0"
#define NTP_SERVER        "pool.ntp.org"
#define GMT_OFFSET_SEC    -18000 // EST (UTC-5)
#define DAYLIGHT_OFFSET   3600   // DST (+1h)

// --- Default Schedule (Matches Web App: 22:30 -> 06:15) ---
#define TARGET_BED_HOUR   22
#define TARGET_BED_MIN    30
#define TARGET_WAKE_HOUR  6
#define TARGET_WAKE_MIN   15

// --- Active Habit Toggles (Matches Web App Defaults) ---
bool includeCaffeine = true;
bool includeAlcohol  = true;
bool includeWorkout  = false;
bool includeNicotine = false;

// --- Hardware Button Pins (Active LOW) ---
#define BTN_PHASE   3 // Green button: Toggle Evening / Morning / Shuffle / Reading
#define BTN_SHUFFLE 4 // White button 1: Next Cognitive Shuffle Noun
#define BTN_READING 5 // White button 2: Refresh Morning Quiet-Hours Reading

// --- Display Modes ---
enum ViewMode {
  MODE_EVENING,
  MODE_MORNING,
  MODE_SHUFFLE,
  MODE_READING
};
ViewMode currentMode = MODE_EVENING;

// --- Cognitive Shuffle Nouns (Exact match from Web App) ---
const char* NOUNS[] = {
  "Velvet cushion", "Pine needle", "Lighthouse", "Amber jar", "Morning dew",
  "Saddle stitch", "Willow bark", "Copper kettle", "River pebble", "Cedar box",
  "Folded linen", "Driftwood", "Clay teapot", "Fern leaf", "Mossy stone",
  "Canvas sail", "Warm wool", "Paper crane", "Silver coin", "Acorn cap"
};
const int NUM_NOUNS = sizeof(NOUNS) / sizeof(NOUNS[0]);
int currentNounIdx = 0;

// --- Fallback Morning Reading (Exact match from Web App) ---
String readingText = "When you arise in the morning, think of what a precious privilege it is to be alive—to breathe, to think, to enjoy, to love. Remember how much more productive it is to meet the day with gratitude than irritation.";
String readingCite = "Marcus Aurelius, Meditations · Philosophy";

// Debounce & Refresh
const unsigned long DEBOUNCE_MS = 300;
const unsigned long AUTO_REFRESH_MS = 15UL * 60UL * 1000UL;
unsigned long lastBtnTime = 0;
unsigned long lastRefreshTime = 0;

EPaper tft;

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

String getFormattedNow() {
  struct tm ti;
  if (!getLocalTime(&ti)) return "--:--";
  return formatClock(ti.tm_hour * 60 + ti.tm_min);
}

void fetchMorningReading() {
  if (WiFi.status() != WL_CONNECTED) return;

  HTTPClient http;
  String endpoint = String(WEB_APP_URL) + "/api/morning-reading";
  http.begin(endpoint);
  http.addHeader("Content-Type", "application/json");
  http.setTimeout(8000);

  int code = http.POST("{\"categories\":[\"inspirational\",\"philosophy\",\"proverbs\"]}");
  if (code == 200) {
    String payload = http.getString();
    StaticJsonDocument<2048> doc;
    if (!deserializeJson(doc, payload)) {
      JsonArray quotes = doc["quotes"];
      if (quotes.size() > 0) {
        readingText = quotes[0]["text"].as<String>();
        readingCite = quotes[0]["cite"].as<String>();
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

void drawHeader(const char* subtitle) {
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
  tft.drawLine(25, 76, 775, 76, TFT_BLACK);
}

void drawFooter(const char* statusMsg) {
  tft.drawLine(25, 405, 775, 405, TFT_BLACK);
  tft.setTextSize(2);
  tft.setCursor(25, 418);
  tft.print("Green: Mode  |  White 1: Shuffle  |  White 2: Reading");
  tft.setCursor(25, 444);
  tft.printf("%s  |  v%s  |  Zero Storage", statusMsg, CURRENT_VERSION);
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

void renderScreen() {
  int bedMin  = TARGET_BED_HOUR * 60 + TARGET_BED_MIN;
  int wakeMin = TARGET_WAKE_HOUR * 60 + TARGET_WAKE_MIN;

  if (currentMode == MODE_EVENING) {
    drawHeader("Evening Wind-Down Protocol (Target Bed: 10:30 PM)");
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
    drawHeader("Morning Anchors (Target Wake: 6:15 AM)");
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
    drawHeader("Morning Quiet-Hours Reading (Screen-Free)");
    drawWordWrapped("\"" + readingText + "\"", 40, 115, 720, 32, 2);
    tft.setTextSize(2);
    tft.setCursor(40, 360);
    tft.print("— " + readingCite);
    drawFooter("Live Reading Ready");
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
  Serial.printf("\nMorning Heavy Circadian Companion v%s booting...\n", CURRENT_VERSION);

  pinMode(BTN_PHASE, INPUT_PULLUP);
  pinMode(BTN_SHUFFLE, INPUT_PULLUP);
  pinMode(BTN_READING, INPUT_PULLUP);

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
  if (wm.autoConnect("SleepCoach-Setup")) {
    Serial.printf("Connected! IP: %s\n", WiFi.localIP().toString().c_str());
    configTime(GMT_OFFSET_SEC, DAYLIGHT_OFFSET, NTP_SERVER);
    delay(1500);
    setupOTA();
  }

  lastRefreshTime = millis();
  renderScreen();
}

void loop() {
  ArduinoOTA.handle();

  unsigned long nowMs = millis();
  if (nowMs - lastBtnTime > DEBOUNCE_MS) {
    if (digitalRead(BTN_PHASE) == LOW) {
      lastBtnTime = nowMs;
      currentMode = (currentMode == MODE_EVENING) ? MODE_MORNING : MODE_EVENING;
      Serial.printf("Switched view -> %d\n", currentMode);
      lastRefreshTime = nowMs;
      renderScreen();
    } else if (digitalRead(BTN_SHUFFLE) == LOW) {
      lastBtnTime = nowMs;
      currentMode = MODE_SHUFFLE;
      currentNounIdx = (currentNounIdx + 1) % NUM_NOUNS;
      Serial.printf("Cognitive Shuffle -> %s\n", NOUNS[currentNounIdx]);
      lastRefreshTime = nowMs;
      renderScreen();
    } else if (digitalRead(BTN_READING) == LOW) {
      lastBtnTime = nowMs;
      currentMode = MODE_READING;
      fetchMorningReading();
      lastRefreshTime = nowMs;
      renderScreen();
    }
  }

  if (nowMs - lastRefreshTime >= AUTO_REFRESH_MS) {
    lastRefreshTime = nowMs;
    renderScreen();
  }

  delay(20);
}