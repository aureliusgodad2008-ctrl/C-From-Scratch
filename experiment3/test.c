/*
    Title   : Municipal Air Quality Index (AQI) & Industrial Emission Auditor (v2)
    Purpose : Core C backend engine for Mumbai AQI calculation, health advisories,
              historical trend tracking, and factory emission violation auditing.
    Storage : Binary flat files (.DAT) storing C structs directly on disk:
              - STATIONS.DAT : Registered monitoring locations (AirStation)
              - AQI_DATA.DAT : Daily pollutant readings & AQI scores (AQIRecord)
              - INDUSTRY.DAT : Registered factories & safe emission limits (IndustryUnit)
              - AUDIT.DAT    : Factory inspection logs & penalties (AuditRecord)
    Modes   : 1) Interactive Terminal Menu (run with no arguments: ./aqi_system)
              2) JSON API Mode for Server.java (run: ./aqi_system --json <cmd> ...)
              3) Self-Test Mode (run: ./aqi_system --test)
*/

/* Standard C Library Headers:
   - <errno.h>  : Checks error codes (like ERANGE) when converting strings to numbers.
   - <limits.h> : Gives min/max limits of integers (INT_MIN, INT_MAX) to prevent overflow.
   - <math.h>   : Provides isnan() and isinf() to reject invalid floating-point values.
   - <stdio.h>  : Input/Output & File functions (printf, scanf, fopen, fread, fwrite, fseek).
   - <stdlib.h> : Environment variables (getenv), string-to-number (strtol, strtod).
   - <string.h> : String helpers (strcpy, strncpy, strcmp, strlen, memset). */
#include <errno.h>
#include <limits.h>
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Fallback password if the OFFICIAL_PASSWORD environment variable is not set */
#define DEFAULT_OFFICIAL_PASSWORD "AIR2026"

/* Default filenames for our 4 binary database files */
#define STATION_FILE  "STATIONS.DAT"
#define AQI_FILE      "AQI_DATA.DAT"
#define INDUSTRY_FILE "INDUSTRY.DAT"
#define AUDIT_FILE    "AUDIT.DAT"

/*
   openDataFile():
   Opens one of our .DAT files in the requested mode:
     "rb"  = Read Binary (must already exist)
     "wb"  = Write Binary (creates new file or erases existing one)
     "ab"  = Append Binary (adds new structs to the end of the file)
     "r+b" = Read + Update Binary in-place (modifies existing bytes without erasing)
   If the DATA_DIR environment variable is set (e.g. "/app/data" in Docker or a temp
   folder during testing), it opens "<DATA_DIR>/<fileName>" instead of current folder.
*/
/* Builds the full file path (inside DATA_DIR if set, or current directory otherwise) */
static void buildDataPath(const char *fileName, char *buf, size_t size) {
    const char *dir = getenv("DATA_DIR"); /* Read folder path from OS environment */
    if (dir != NULL && dir[0] != '\0') {
        size_t len = strlen(dir);
        /* Avoid adding a duplicate '/' if DATA_DIR already ends with '/' or '\' */
        if (dir[len - 1] == '/' || dir[len - 1] == '\\') {
            snprintf(buf, size, "%s%s", dir, fileName);
        } else {
            snprintf(buf, size, "%s/%s", dir, fileName);
        }
    } else {
        snprintf(buf, size, "%s", fileName);
    }
}

static FILE* openDataFile(const char *fileName, const char *mode) {
    char path[512];
    buildDataPath(fileName, path, sizeof(path));
    return fopen(path, mode);
}

/*
   parseStrictInt():
   Safely converts text (like "101") into an integer.
   Unlike atoi() (which silently turns "abc" into 0), strtol() lets us verify that:
     1) The string is not empty
     2) Every single character was a valid digit (*end == '\0')
     3) The number fits inside a standard C int (INT_MIN .. INT_MAX)
   Returns 1 on success (storing result in *out), or 0 if invalid.
*/
static int parseStrictInt(const char *s, int *out) {
    char *end = NULL;
    long val;
    if (s == NULL || s[0] == '\0') return 0;
    errno = 0;
    val = strtol(s, &end, 10); /* Base-10 conversion */
    if (errno == ERANGE || end == s || *end != '\0') return 0;
    if (val < INT_MIN || val > INT_MAX) return 0;
    *out = (int)val;
    return 1;
}

/*
   parseStrictFloat():
   Safely converts text (like "62.5") into a float.
   Rejects non-numeric text (like "1.5x") as well as NaN/Infinity.
   Returns 1 on success (storing result in *out), or 0 if invalid.
*/
static int parseStrictFloat(const char *s, float *out) {
    char *end = NULL;
    double val;
    if (s == NULL || s[0] == '\0') return 0;
    errno = 0;
    val = strtod(s, &end);
    if (errno == ERANGE || end == s || *end != '\0') return 0;
    if (isnan(val) || isinf(val)) return 0;
    *out = (float)val;
    return 1;
}

/*
   copyBoundedStr():
   Safely copies 'src' into fixed-size buffer 'dst' (up to dstSize - 1 bytes)
   and always appends a '\0' terminator to prevent buffer overreads/truncation bugs.
*/
static void copyBoundedStr(char *dst, size_t dstSize, const char *src) {
    size_t i = 0;
    if (dst == NULL || dstSize == 0) return;
    if (src != NULL) {
        for (; i < dstSize - 1 && src[i] != '\0'; i++) {
            dst[i] = src[i];
        }
    }
    dst[i] = '\0';
}

/*
   readIntPrompt() / readFloatPrompt():
   Safe interactive terminal input helpers.
   When scanf() fails because the user typed letters (like "abc"), the invalid characters
   normally stay stuck in stdin, causing an infinite loop. These helpers drain the bad
   line with getchar() and ask again (or return fallback on EOF).
*/
static int readIntPrompt(const char *prompt, int eofFallback) {
    int val;
    for (;;) {
        int rc;
        if (prompt != NULL) printf("%s", prompt);
        rc = scanf("%d", &val);
        if (rc == 1) return val;
        if (rc == EOF) return eofFallback;
        int ch;
        while ((ch = getchar()) != '\n' && ch != EOF) {}
        printf("Invalid integer. Please try again.\n");
    }
}

static float readFloatPrompt(const char *prompt, float eofFallback) {
    float val;
    for (;;) {
        int rc;
        if (prompt != NULL) printf("%s", prompt);
        rc = scanf("%f", &val);
        if (rc == 1) return val;
        if (rc == EOF) return eofFallback;
        int ch;
        while ((ch = getchar()) != '\n' && ch != EOF) {}
        printf("Invalid number. Please try again.\n");
    }
}

/* ---------------- GLOBAL 1D & 2D LOOKUP ARRAYS (MODULE 4) ---------------- */
/* Index order [0..7] is shared across pollutantNames, safeLimits, and concentration tables */

char pollutantNames[8][10] = {
    "PM10", "PM2.5", "NO2", "O3", "CO", "SO2", "NH3", "Pb"
};

/* Human-readable CPCB measurement range shown in CLI detail tables */
char pollutantRanges[8][12] = {
    "0-430+", "0-250+", "0-400+", "0-748+",
    "0-34+",  "0-1600+", "0-1800+", "0-3.5+"
};

/* Official CPCB 24-hr/8-hr safe threshold for each of the 8 pollutants (CO is in mg/m3, others ug/m3) */
float safeLimits[8] = {
    100.0, 60.0, 80.0, 100.0, 2.0, 80.0, 400.0, 1.0
};

/* Subset of 5 pollutants tracked during factory/industrial emission audits */
char indPollutants[5][10] = {
    "PM10", "PM2.5", "SO2", "NO2", "CO"
};

/* 2D Lookup Table: Lower concentration boundary for each pollutant [8] across the 6 AQI bands [6]
   Band 0=Good(0-50), 1=Satisfactory(51-100), 2=Moderate(101-200), 3=Poor(201-300), 4=Very Poor(301-400), 5=Severe(401-500) */
float concentrationLow[8][6] = {
    {0.0, 51.0, 101.0, 251.0, 351.0, 431.0},   /* PM10 */
    {0.0, 31.0, 61.0,  91.0,  121.0, 251.0},   /* PM2.5 */
    {0.0, 41.0, 81.0,  181.0, 281.0, 401.0},   /* NO2 */
    {0.0, 51.0, 101.0, 169.0, 209.0, 749.0},   /* O3 */
    {0.0, 1.1,  2.1,   10.1,  17.1,  34.1},    /* CO */
    {0.0, 41.0, 81.0,  381.0, 801.0, 1601.0},  /* SO2 */
    {0.0, 201.0, 401.0, 801.0, 1201.0, 1801.0},/* NH3 */
    {0.0, 0.6,  1.1,   2.1,   3.1,   3.6}      /* Pb */
};

/* 2D Lookup Table: Upper concentration boundary for each pollutant [8] across the 6 AQI bands [6] */
float concentrationHigh[8][6] = {
    {50.0,  100.0, 250.0, 350.0,  430.0,  550.0},  /* PM10 */
    {30.0,  60.0,  90.0,  120.0,  250.0,  380.0},  /* PM2.5 */
    {40.0,  80.0,  180.0, 280.0,  400.0,  520.0},  /* NO2 */
    {50.0,  100.0, 168.0, 208.0,  748.0,  900.0},  /* O3 */
    {1.0,   2.0,   10.0,  17.0,   34.0,   50.0},   /* CO */
    {40.0,  80.0,  380.0, 800.0,  1600.0, 2100.0}, /* SO2 */
    {200.0, 400.0, 800.0, 1200.0, 1800.0, 2400.0}, /* NH3 */
    {0.5,   1.0,   2.0,   3.0,    3.5,    5.0}     /* Pb */
};

/* Corresponding AQI output ranges [I_lo, I_hi] for each of the 6 CPCB bands */
int aqiLow[6]  = {0,  51,  101, 201, 301, 401};
int aqiHigh[6] = {50, 100, 200, 300, 400, 500};

/* ---------------- CUSTOM STRUCTURES (MODULE 4) ---------------- */
/* Each struct represents one fixed-size record stored directly in a binary .DAT file */

/* Represents one air monitoring station (stored in STATIONS.DAT) */
typedef struct {
    int stationID;
    char stationName[30];
    char city[25];
} AirStation;

/* Represents one AQI snapshot for a station on a date (stored in AQI_DATA.DAT) */
typedef struct {
    int stationID;
    char date[12];
    float pollutants[8]; /* Raw sensor readings (-1 means sensor offline/unavailable) */
    int dataHours;       /* Hours of valid sensor data out of 24 (CPCB needs >= 16) */
    int subIndex[8];     /* Individual CPCB sub-index computed for each pollutant */
    int aqi;             /* Final AQI = maximum of all sub-indices (-1 if insufficient data) */
    char responsible[10];/* Culprit pollutant name that produced the highest sub-index */
} AQIRecord;

/* Represents a registered factory/industry and its allowed limits (stored in INDUSTRY.DAT) */
typedef struct {
    int industryID;
    char industryName[30];
    char zone[25];
    float limits[5];     /* Max allowed levels for [PM10, PM2.5, SO2, NO2, CO] */
    float penaltyRate;   /* Fine in INR per unit above limit */
} IndustryUnit;

/* Represents a single factory inspection/audit result (stored in AUDIT.DAT) */
typedef struct {
    int industryID;
    char date[12];
    float measured[5];     /* Measured emissions for [PM10, PM2.5, SO2, NO2, CO] */
    int violation;         /* 1 = exceeded limits, 0 = within limits (CLEAR) */
    float totalExcess;     /* Sum of excess units above permissible limits */
    float simulatedPenalty;/* totalExcess * industry.penaltyRate */
} AuditRecord;

/* ---------------- FUNCTION PROTOTYPES (MODULE 3) ---------------- */
/* Forward declarations tell the C compiler about function signatures before they are defined below */

void loadSampleData();
int subIndexForPollutant(int p, float val);
void calculateAQI(AQIRecord *r);
const char* getCategory(int aqi);
int getRiskTier(int aqi);
const char* getHealthAdvisory(int aqi);

int getStation(int id, AirStation *res);
int getIndustry(int id, IndustryUnit *res);
int getLatestAQI(int id, AQIRecord *res);
void listStationIDs();
void listIndustryIDs();

void addStation();
void recordAQI();
void editAQIReading();
void viewAQIReport();
void viewDetailedAQI();
void viewStationHistory();
void addIndustry();
void auditIndustry();
void viewAuditAlerts();
void officialMenu();
void publicMenu();

/* ---------------- PRE-LOADED MULTI-CITY DATA (6 CITIES x 8 STATIONS = 48) WITH 3-DAY HISTORY ---------------- */
/*
   loadSampleData():
   Checks if STATIONS.DAT already exists. If it does, we do nothing so user-edited
   records are preserved. If this is the very first run (files don't exist yet),
   it creates and populates all 4 .DAT files with 48 stations across 6 Indian cities
   (8 localities per city), 144 AQI records (3 days x 48 stations), 8 multi-city
   industrial units, and 8 sample emission audits.
*/
void loadSampleData() {
    FILE *fp = openDataFile(STATION_FILE, "rb");
    if (fp != NULL) {
        fclose(fp);
        return; /* Already initialized; preserve saved & edited records */
    }

    int i, j, d;

    AirStation sampleStations[48] = {
        /* Mumbai (8 stations) */
        {101, "Colaba",               "Mumbai"},
        {102, "Worli",                "Mumbai"},
        {103, "Bandra Kurla Complex", "Mumbai"},
        {104, "Andheri East",         "Mumbai"},
        {105, "Deonar",               "Mumbai"},
        {131, "Borivali East",        "Mumbai"},
        {132, "Kurla",                "Mumbai"},
        {133, "Powai",                "Mumbai"},
        /* Delhi (8 stations) */
        {106, "Anand Vihar",          "Delhi"},
        {107, "RK Puram",             "Delhi"},
        {108, "Dwarka",               "Delhi"},
        {109, "Punjabi Bagh",         "Delhi"},
        {110, "ITO",                  "Delhi"},
        {134, "Rohini",               "Delhi"},
        {135, "Connaught Place",      "Delhi"},
        {136, "Okhla Phase II",       "Delhi"},
        /* Bengaluru (8 stations) */
        {111, "Whitefield",           "Bengaluru"},
        {112, "Silk Board",           "Bengaluru"},
        {113, "Hebbal",               "Bengaluru"},
        {114, "Jayanagar",            "Bengaluru"},
        {115, "Peenya",               "Bengaluru"},
        {137, "Koramangala",          "Bengaluru"},
        {138, "Indiranagar",          "Bengaluru"},
        {139, "Electronic City",      "Bengaluru"},
        /* Pune (8 stations) */
        {116, "Shivajinagar",         "Pune"},
        {117, "Hadapsar",             "Pune"},
        {118, "Hinjewadi",            "Pune"},
        {119, "Kothrud",              "Pune"},
        {120, "Pimpri-Chinchwad",     "Pune"},
        {140, "Baner",                "Pune"},
        {141, "Viman Nagar",          "Pune"},
        {142, "Wakad",                "Pune"},
        /* Chennai (8 stations) */
        {121, "Velachery",            "Chennai"},
        {122, "Manali",               "Chennai"},
        {123, "Adyar",                "Chennai"},
        {124, "Anna Nagar",           "Chennai"},
        {125, "Guindy",               "Chennai"},
        {143, "T. Nagar",             "Chennai"},
        {144, "Tambaram",             "Chennai"},
        {145, "Perambur",             "Chennai"},
        /* Hyderabad (8 stations) */
        {126, "Jubilee Hills",        "Hyderabad"},
        {127, "Sanathnagar",          "Hyderabad"},
        {128, "Gachibowli",           "Hyderabad"},
        {129, "Secunderabad",         "Hyderabad"},
        {130, "Uppal",                "Hyderabad"},
        {146, "Banjara Hills",        "Hyderabad"},
        {147, "Madhapur",             "Hyderabad"},
        {148, "Kukatpally",           "Hyderabad"}
    };

    float baseReadings[48][8] = {
        /* Mumbai (8): PM10, PM2.5, NO2, O3, CO, SO2, NH3, Pb */
        {54.0,  33.0, 22.0, 38.0, 0.7, 11.0, 18.0, 0.2},
        {78.0,  47.0, 30.0, 48.0, 0.8, 15.0, 22.0, 0.2},
        {146.0, 68.0, 50.0, 58.0, 1.4, 20.0, 34.0, 0.4},
        {148.0, 70.0, 48.0, 54.0, 1.3, 19.0, 32.0, 0.4},
        {184.0, 77.0, 58.0, 62.0, 1.6, 26.0, 40.0, 0.5},
        {71.0,  39.0, 27.0, 44.0, 0.8, 13.0, 20.0, 0.2},
        {156.0, 71.0, 52.0, 56.0, 1.4, 21.0, 35.0, 0.4},
        {82.0,  46.0, 29.0, 46.0, 0.8, 14.0, 21.0, 0.2},
        /* Delhi (8) */
        {310.0, 165.0, 82.0, 68.0, 2.4, 28.0, 52.0, 0.7},
        {245.0, 118.0, 66.0, 60.0, 1.9, 22.0, 42.0, 0.6},
        {215.0, 102.0, 58.0, 56.0, 1.7, 19.0, 38.0, 0.5},
        {272.0, 136.0, 72.0, 64.0, 2.1, 25.0, 46.0, 0.6},
        {286.0, 144.0, 78.0, 62.0, 2.2, 24.0, 48.0, 0.6},
        {268.0, 132.0, 70.0, 62.0, 2.0, 24.0, 44.0, 0.6},
        {228.0, 110.0, 64.0, 58.0, 1.8, 21.0, 40.0, 0.5},
        {294.0, 152.0, 80.0, 66.0, 2.3, 27.0, 49.0, 0.7},
        /* Bengaluru (8) */
        {62.0,  34.0, 26.0, 42.0, 0.7, 10.0, 16.0, 0.2},
        {88.0,  49.0, 38.0, 48.0, 1.0, 14.0, 22.0, 0.3},
        {58.0,  31.0, 22.0, 40.0, 0.6,  9.0, 15.0, 0.2},
        {46.0,  25.0, 18.0, 36.0, 0.5,  8.0, 14.0, 0.1},
        {112.0, 61.0, 44.0, 52.0, 1.2, 18.0, 28.0, 0.3},
        {76.0,  42.0, 31.0, 44.0, 0.8, 12.0, 19.0, 0.2},
        {71.0,  38.0, 28.0, 43.0, 0.8, 11.0, 18.0, 0.2},
        {96.0,  53.0, 39.0, 49.0, 1.1, 16.0, 25.0, 0.3},
        /* Pune (8) */
        {96.0,  52.0, 34.0, 46.0, 0.9, 14.0, 24.0, 0.3},
        {128.0, 64.0, 42.0, 50.0, 1.1, 17.0, 29.0, 0.3},
        {74.0,  40.0, 28.0, 44.0, 0.8, 12.0, 19.0, 0.2},
        {68.0,  37.0, 24.0, 41.0, 0.7, 11.0, 18.0, 0.2},
        {138.0, 69.0, 46.0, 54.0, 1.3, 21.0, 32.0, 0.4},
        {82.0,  44.0, 30.0, 45.0, 0.8, 13.0, 21.0, 0.2},
        {104.0, 56.0, 37.0, 48.0, 1.0, 16.0, 26.0, 0.3},
        {112.0, 58.0, 38.0, 49.0, 1.0, 17.0, 27.0, 0.3},
        /* Chennai (8) */
        {66.0,  35.0, 24.0, 42.0, 0.7, 12.0, 20.0, 0.2},
        {152.0, 72.0, 52.0, 58.0, 1.5, 29.0, 36.0, 0.4},
        {48.0,  26.0, 19.0, 35.0, 0.5,  9.0, 14.0, 0.1},
        {72.0,  39.0, 27.0, 44.0, 0.8, 13.0, 21.0, 0.2},
        {94.0,  51.0, 36.0, 47.0, 1.0, 16.0, 24.0, 0.3},
        {84.0,  45.0, 32.0, 46.0, 0.9, 15.0, 22.0, 0.2},
        {57.0,  30.0, 21.0, 39.0, 0.6, 10.0, 16.0, 0.2},
        {108.0, 57.0, 39.0, 50.0, 1.1, 18.0, 26.0, 0.3},
        /* Hyderabad (8) */
        {61.0,  32.0, 22.0, 39.0, 0.6, 10.0, 17.0, 0.2},
        {134.0, 66.0, 45.0, 53.0, 1.2, 22.0, 30.0, 0.4},
        {79.0,  43.0, 30.0, 45.0, 0.8, 13.0, 21.0, 0.2},
        {91.0,  49.0, 35.0, 47.0, 0.9, 15.0, 24.0, 0.3},
        {118.0, 61.0, 41.0, 51.0, 1.1, 19.0, 28.0, 0.3},
        {68.0,  36.0, 25.0, 41.0, 0.7, 11.0, 18.0, 0.2},
        {102.0, 54.0, 37.0, 49.0, 1.0, 16.0, 25.0, 0.3},
        {124.0, 62.0, 43.0, 52.0, 1.2, 20.0, 29.0, 0.3}
    };

    int sampleCount = (int)(sizeof(sampleStations) / sizeof(sampleStations[0]));

    /* 3-day multiplier so sample data shows an improving/changing trend in history */
    char sampleDates[3][12] = {"22-11-2026", "23-11-2026", "24-11-2026"};
    float dayScale[3] = {1.12, 1.05, 1.00};

    /* Write all 48 AirStation structs in one binary write */
    fp = openDataFile(STATION_FILE, "wb");
    if (fp != NULL) {
        fwrite(sampleStations, sizeof(AirStation), (size_t)sampleCount, fp);
        fclose(fp);
    }

    /* Generate 3 days x 48 stations = 144 AQIRecord entries and write to AQI_DATA.DAT */
    fp = openDataFile(AQI_FILE, "wb");
    if (fp != NULL) {
        for (d = 0; d < 3; d++) {
            for (i = 0; i < sampleCount; i++) {
                AQIRecord r;
                r.stationID = sampleStations[i].stationID;
                strcpy(r.date, sampleDates[d]);
                r.dataHours = 24;
                for (j = 0; j < 8; j++) {
                    r.pollutants[j] = baseReadings[i][j] * dayScale[d];
                }
                calculateAQI(&r); /* Compute sub-indices & final AQI before saving */
                fwrite(&r, sizeof(AQIRecord), 1, fp);
            }
        }
        fclose(fp);
    }

    IndustryUnit sampleInd[8] = {
        {201, "Mahul Refinery Unit",      "Chembur (Mumbai)",        {100.0, 60.0, 80.0, 80.0, 2.0}, 500.0},
        {202, "Andheri Steel Works",      "Andheri MIDC (Mumbai)",   {100.0, 60.0, 80.0, 80.0, 2.0}, 400.0},
        {203, "Deonar Chemical Plant",    "Deonar (Mumbai)",         {100.0, 60.0, 80.0, 80.0, 2.0}, 600.0},
        {204, "Okhla Thermal Boiler",     "Okhla Phase II (Delhi)",  {100.0, 60.0, 80.0, 80.0, 2.0}, 750.0},
        {205, "Peenya Foundry Works",     "Peenya Ind. (Bengaluru)", {100.0, 60.0, 80.0, 80.0, 2.0}, 450.0},
        {206, "Pimpri Auto Forgings",     "MIDC Bhosari (Pune)",     {100.0, 60.0, 80.0, 80.0, 2.0}, 500.0},
        {207, "Manali Petrochem Complex", "Manali (Chennai)",        {100.0, 60.0, 80.0, 80.0, 2.0}, 650.0},
        {208, "Sanathnagar Pharma Unit",  "IDA (Hyderabad)",         {100.0, 60.0, 80.0, 80.0, 2.0}, 550.0}
    };

    fp = openDataFile(INDUSTRY_FILE, "wb");
    if (fp != NULL) {
        fwrite(sampleInd, sizeof(IndustryUnit), 8, fp);
        fclose(fp);
    }

    float sampleAudits[8][5] = {
        {90.0,  52.0, 65.0, 60.0, 1.5}, /* Clear */
        {135.0, 72.0, 85.0, 70.0, 1.8}, /* Violation */
        {160.0, 85.0, 95.0, 88.0, 2.5}, /* Violation */
        {210.0, 96.0, 110.0, 94.0, 2.8},/* Violation */
        {95.0,  54.0, 70.0, 62.0, 1.4}, /* Clear */
        {118.0, 68.0, 76.0, 74.0, 1.9}, /* Violation */
        {142.0, 75.0, 92.0, 84.0, 2.1}, /* Violation */
        {88.0,  49.0, 68.0, 58.0, 1.3}  /* Clear */
    };

    fp = openDataFile(AUDIT_FILE, "wb");
    if (fp != NULL) {
        for (i = 0; i < 8; i++) {
            AuditRecord a;
            float excess = 0.0;
            a.industryID = sampleInd[i].industryID;
            strcpy(a.date, "24-11-2026");
            for (j = 0; j < 5; j++) {
                a.measured[j] = sampleAudits[i][j];
                if (a.measured[j] > sampleInd[i].limits[j]) {
                    excess += (a.measured[j] - sampleInd[i].limits[j]);
                }
            }
            a.totalExcess = excess;
            a.violation = (excess > 0.0) ? 1 : 0;
            a.simulatedPenalty = excess * sampleInd[i].penaltyRate;
            fwrite(&a, sizeof(AuditRecord), 1, fp);
        }
        fclose(fp);
    }
}

/* ---------------- UPGRADED AQI & HEALTH RISK ENGINE ---------------- */

/*
   subIndexForPollutant(p, val):
   Converts raw pollutant concentration 'val' for pollutant index 'p' (0..7)
   into an Indian CPCB Sub-Index (0..500) using linear interpolation:
     SubIndex = ((I_hi - I_lo) / (B_hi - B_lo)) * (val - B_lo) + I_lo
   Returns -1 if the sensor value is negative (offline/missing).
*/
int subIndexForPollutant(int p, float val) {
    int i;
    float result;

    if (val < 0.0)
        return -1; /* -1 means sensor offline */

    /* Continuous 6-band linear interpolation up to AQI 500 */
    for (i = 0; i < 6; i++) {
        if (val <= concentrationHigh[p][i]) {
            /* Clamp values sitting in the decimal gap between bands (e.g., 50.4 between 50 and 51) */
            if (val < concentrationLow[p][i])
                val = concentrationLow[p][i];
            result = ((float)(aqiHigh[i] - aqiLow[i]) /
                     (concentrationHigh[p][i] - concentrationLow[p][i])) *
                     (val - concentrationLow[p][i]) + aqiLow[i];
            return (int)(result + 0.5); /* +0.5 rounds to nearest integer */
        }
    }

    /* Concentrations above the highest Severe threshold cap at 500 */
    return 500;
}

/*
   calculateAQI(AQIRecord *r):
   Takes a pointer to an AQIRecord ('*' means pointer, '->' accesses struct fields through it)
   so it can modify subIndex[], aqi, and responsible directly inside the caller's struct.
   Per official CPCB rules:
     1) At least 3 pollutants must have valid readings
     2) At least one particulate pollutant (PM10 [0] or PM2.5 [1]) must be present
     3) At least 16 hours of sensor data must be available
   If valid, Final AQI = the highest (worst) sub-index among all pollutants.
*/
void calculateAQI(AQIRecord *r) {
    int i, count = 0, hasPM = 0, maxAQI = -1, maxIndex = -1;

    for (i = 0; i < 8; i++) {
        r->subIndex[i] = subIndexForPollutant(i, r->pollutants[i]);

        if (r->subIndex[i] >= 0) {
            count++;
            if (i == 0 || i == 1) /* 0 = PM10, 1 = PM2.5 */
                hasPM = 1;

            if (r->subIndex[i] > maxAQI) {
                maxAQI = r->subIndex[i];
                maxIndex = i;
            }
        }
    }

    /* CPCB Validity Rules: min 3 pollutants, PM10 or PM2.5 present, >= 16 hrs */
    if (count < 3 || hasPM == 0 || r->dataHours < 16) {
        r->aqi = -1;
        strcpy(r->responsible, "NONE");
    } else {
        r->aqi = maxAQI;
        strcpy(r->responsible, pollutantNames[maxIndex]);
    }
}

/*
   getBandIndex(aqi):
   Maps any CPCB AQI score to a uniform index 0..6:
     0 = Insufficient (<0), 1 = Good (0-50), 2 = Satisfactory (51-100),
     3 = Moderate (101-200), 4 = Poor (201-300), 5 = Very Poor (301-400), 6 = Severe (401+)
*/
static int getBandIndex(int aqi) {
    static const int upperBounds[5] = {50, 100, 200, 300, 400};
    int i;
    if (aqi < 0) return 0;
    for (i = 0; i < 5; i++) {
        if (aqi <= upperBounds[i]) return i + 1;
    }
    return 6;
}

/* Maps numeric AQI (0..500) to the 6 official CPCB category labels */
const char* getCategory(int aqi) {
    static const char *labels[7] = {
        "Insufficient", "Good", "Satisfactory", "Moderate", "Poor", "Very Poor", "Severe"
    };
    return labels[getBandIndex(aqi)];
}

/* Maps numeric AQI to a 1..6 severity score (0 if insufficient) */
int getRiskTier(int aqi) {
    return getBandIndex(aqi);
}

/* Returns a human-readable health recommendation based on the AQI score */
const char* getHealthAdvisory(int aqi) {
    static const char *advisories[7] = {
        "Insufficient sensor readings; verify local monitoring status.",
        "Clean air. Ideal for outdoor exercise and natural home ventilation.",
        "Acceptable air. Sensitive individuals should monitor minor symptoms.",
        "Moderate pollution. Asthma, lung, and heart patients should limit long exertion.",
        "Poor air. Wear an N95 mask outdoors and avoid heavy jogging near traffic.",
        "Very Poor air. Move workouts indoors, close windows, and run an air purifier.",
        "Severe emergency. Stay indoors, use HEPA filtration, and wear N95 if stepping out."
    };
    return advisories[getBandIndex(aqi)];
}

/* ---------------- SINGLE-PASS PRELOAD, STATS & TREND HELPERS ---------------- */

typedef struct {
    int stationID;
    AQIRecord latest;
} PreloadedAQI;

typedef struct {
    int validCount;
    int aboveSafe;
    float totalAQI;
    int minAQI;
    int maxAQI;
    char cleanestName[30];
    char worstName[30];
} AggregateStats;

static void initAggregateStats(AggregateStats *agg) {
    agg->validCount = 0;
    agg->aboveSafe = 0;
    agg->totalAQI = 0.0f;
    agg->minAQI = 9999;
    agg->maxAQI = -1;
    copyBoundedStr(agg->cleanestName, sizeof(agg->cleanestName), "N/A");
    copyBoundedStr(agg->worstName, sizeof(agg->worstName), "N/A");
}

static void updateAggregateStats(AggregateStats *agg, const char *stationName, int aqi) {
    if (aqi < 0) return;
    agg->validCount++;
    agg->totalAQI += (float)aqi;
    if (aqi > 100) agg->aboveSafe++;
    if (aqi < agg->minAQI) {
        agg->minAQI = aqi;
        copyBoundedStr(agg->cleanestName, sizeof(agg->cleanestName), stationName);
    }
    if (aqi > agg->maxAQI) {
        agg->maxAQI = aqi;
        copyBoundedStr(agg->worstName, sizeof(agg->worstName), stationName);
    }
}

/* Classifies overall historical AQI direction using +/-3 tolerance */
static const char* computeTrendLabel(int validCount, int firstAQI, int lastAQI) {
    if (validCount >= 2) {
        if (lastAQI < firstAQI - 3) return "Improving";
        if (lastAQI > firstAQI + 3) return "Worsening";
        return "Stable";
    }
    if (validCount == 1) return "Single Reading";
    return "Insufficient";
}

/*
   preloadLatestAQIs():
   Scans AQI_DATA.DAT once linearly (O(R)) instead of reopening the file once per station
   (which previously caused S x R disk scans during full-city reports).
   Caller owns *outList and must free(*outList). Returns 1 on success, 0 on OOM.
*/
static int preloadLatestAQIs(PreloadedAQI **outList, int *outCount) {
    FILE *fp = openDataFile(AQI_FILE, "rb");
    PreloadedAQI *list;
    AQIRecord r;
    int cap = 64, count = 0, i;

    *outList = NULL;
    *outCount = 0;
    if (fp == NULL) return 1;

    list = (PreloadedAQI*)malloc((size_t)cap * sizeof(PreloadedAQI));
    if (list == NULL) {
        fclose(fp);
        return 0;
    }

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
        int foundIdx = -1;
        for (i = 0; i < count; i++) {
            if (list[i].stationID == r.stationID) {
                foundIdx = i;
                break;
            }
        }
        if (foundIdx != -1) {
            list[foundIdx].latest = r; /* Overwrite with newer chronological record */
        } else {
            if (count == cap) {
                PreloadedAQI *grown;
                cap *= 2;
                grown = (PreloadedAQI*)realloc(list, (size_t)cap * sizeof(PreloadedAQI));
                if (grown == NULL) {
                    free(list);
                    fclose(fp);
                    return 0;
                }
                list = grown;
            }
            list[count].stationID = r.stationID;
            list[count].latest = r;
            count++;
        }
    }
    fclose(fp);
    *outList = list;
    *outCount = count;
    return 1;
}

static int findPreloadedAQI(const PreloadedAQI *list, int count, int stationID, AQIRecord *res) {
    int i;
    for (i = 0; i < count; i++) {
        if (list[i].stationID == stationID) {
            *res = list[i].latest;
            return 1;
        }
    }
    return 0;
}

/* Preloads INDUSTRY.DAT once linearly for O(1)-disk audit reporting */
static int preloadIndustries(IndustryUnit **outList, int *outCount) {
    FILE *fp = openDataFile(INDUSTRY_FILE, "rb");
    IndustryUnit *list;
    IndustryUnit u;
    int cap = 16, count = 0;

    *outList = NULL;
    *outCount = 0;
    if (fp == NULL) return 1;

    list = (IndustryUnit*)malloc((size_t)cap * sizeof(IndustryUnit));
    if (list == NULL) {
        fclose(fp);
        return 0;
    }

    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
        if (count == cap) {
            IndustryUnit *grown;
            cap *= 2;
            grown = (IndustryUnit*)realloc(list, (size_t)cap * sizeof(IndustryUnit));
            if (grown == NULL) {
                free(list);
                fclose(fp);
                return 0;
            }
            list = grown;
        }
        list[count++] = u;
    }
    fclose(fp);
    *outList = list;
    *outCount = count;
    return 1;
}

static const char* findPreloadedIndustryName(const IndustryUnit *list, int count, int industryID) {
    int i;
    for (i = 0; i < count; i++) {
        if (list[i].industryID == industryID) return list[i].industryName;
    }
    return "Unknown";
}

/* ---------------- BINARY FILE SEARCH HELPERS ---------------- */
/* These helpers scan .DAT files sequentially one struct at a time using fread() */

/* Searches STATIONS.DAT for 'id'. Copies into *res and returns 1 if found, else 0. */
int getStation(int id, AirStation *res) {
    FILE *fp = openDataFile(STATION_FILE, "rb");
    AirStation s;
    if (fp == NULL) return 0;

    /* fread() returns 1 each time a full AirStation struct is read from disk */
    while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
        if (s.stationID == id) {
            *res = s;
            fclose(fp);
            return 1;
        }
    }
    fclose(fp);
    return 0;
}

/* Searches INDUSTRY.DAT for 'id'. Copies into *res and returns 1 if found, else 0. */
int getIndustry(int id, IndustryUnit *res) {
    FILE *fp = openDataFile(INDUSTRY_FILE, "rb");
    IndustryUnit u;
    if (fp == NULL) return 0;

    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
        if (u.industryID == id) {
            *res = u;
            fclose(fp);
            return 1;
        }
    }
    fclose(fp);
    return 0;
}

/* Scans AQI_DATA.DAT from start to finish; because newer records are appended at the
   end, the last match found is the latest reading for station 'id'. */
int getLatestAQI(int id, AQIRecord *res) {
    FILE *fp = openDataFile(AQI_FILE, "rb");
    AQIRecord r;
    int found = 0;
    if (fp == NULL) return 0;

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
        if (r.stationID == id) {
            *res = r;
            found = 1;
        }
    }
    fclose(fp);
    return found;
}

/* Prints [ID:Name] pairs for all registered stations (used as prompts in terminal mode) */
void listStationIDs() {
    FILE *fp = openDataFile(STATION_FILE, "rb");
    AirStation s;
    int count = 0;
    if (fp == NULL) return;

    printf("Stations: ");
    while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
        printf("[%d:%s] ", s.stationID, s.stationName);
        count++;
        if (count % 4 == 0) printf("\n          ");
    }
    printf("\n");
    fclose(fp);
}

/* Prints [ID:Name] pairs for all registered industries (used as prompts in terminal mode) */
void listIndustryIDs() {
    FILE *fp = openDataFile(INDUSTRY_FILE, "rb");
    IndustryUnit u;
    if (fp == NULL) return;

    printf("Industries: ");
    while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
        printf("[%d:%s] ", u.industryID, u.industryName);
    }
    printf("\n");
    fclose(fp);
}

/* ---------------- STATION & AQI OPERATIONS ---------------- */

/* Interactive CLI function: prompts user for a new station and appends it to STATIONS.DAT */
void addStation() {
    AirStation s, temp;
    FILE *fp;

    printf("\n--- REGISTER AIR STATION ---\n");
    listStationIDs();
    s.stationID = readIntPrompt("New Station ID: ", -1);
    if (s.stationID <= 0) {
        printf("Error: Station ID must be positive.\n");
        return;
    }

    if (getStation(s.stationID, &temp)) {
        printf("Error: Station ID already exists.\n");
        return;
    }

    /* " %29[^\n]" skips leading whitespace/newline and reads up to 29 chars until Enter */
    printf("Station / Area Name: ");
    scanf(" %29[^\n]", s.stationName);
    printf("City: ");
    scanf(" %24[^\n]", s.city);

    fp = openDataFile(STATION_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening station file.\n");
        return;
    }
    fwrite(&s, sizeof(AirStation), 1, fp);
    fclose(fp);

    printf("Station registered successfully.\n");
}

/*
   filterBinaryRecords():
   Safely deletes all records matching targetId from a binary .DAT file by copying
   all remaining records to a temporary .TMP file and atomically replacing the original.
   Note: Every struct (AirStation, AQIRecord, IndustryUnit, AuditRecord) stores its
   ID integer as its very first field (offset 0).
*/
static int filterBinaryRecords(const char *fileName, size_t recSize, int targetId, int *removedCount) {
    char origPath[512], tmpPath[520], bakPath[520];
    char buf[512];
    FILE *src, *dst;
    int removed = 0;

    if (recSize > sizeof(buf)) return 0;
    buildDataPath(fileName, origPath, sizeof(origPath));
    snprintf(tmpPath, sizeof(tmpPath), "%s.TMP", origPath);
    snprintf(bakPath, sizeof(bakPath), "%s.BAK", origPath);

    src = fopen(origPath, "rb");
    if (src == NULL) {
        if (removedCount != NULL) *removedCount = 0;
        return 1; /* File does not exist yet; nothing to remove */
    }

    dst = fopen(tmpPath, "wb");
    if (dst == NULL) {
        fclose(src);
        return 0;
    }

    while (fread(buf, recSize, 1, src) == 1) {
        int recId = 0;
        memcpy(&recId, buf, sizeof(int));
        if (recId == targetId) {
            removed++;
        } else if (fwrite(buf, recSize, 1, dst) != 1) {
            fclose(src);
            fclose(dst);
            remove(tmpPath);
            return 0;
        }
    }

    fclose(src);
    if (fflush(dst) != 0 || fclose(dst) != 0) {
        remove(tmpPath);
        return 0;
    }

    /* Preserve original as .BAK before swap so rename failures can roll back safely */
    remove(bakPath);
    if (rename(origPath, bakPath) != 0) {
        remove(tmpPath);
        return 0;
    }
    if (rename(tmpPath, origPath) != 0) {
        rename(bakPath, origPath);
        remove(tmpPath);
        return 0;
    }
    remove(bakPath);

    if (removedCount != NULL) *removedCount = removed;
    return 1;
}

/* Deletes a station from STATIONS.DAT and cascades to remove its records from AQI_DATA.DAT */
static int deleteStationById(int id, int *aqiRemoved, char *errBuf, size_t errSz) {
    AirStation s;
    int stRemoved = 0, histRemoved = 0;
    if (id <= 0 || !getStation(id, &s)) {
        snprintf(errBuf, errSz, "Station not found.");
        return 0;
    }
    if (!filterBinaryRecords(STATION_FILE, sizeof(AirStation), id, &stRemoved) || stRemoved == 0) {
        snprintf(errBuf, errSz, "Failed to remove station.");
        return 0;
    }
    if (!filterBinaryRecords(AQI_FILE, sizeof(AQIRecord), id, &histRemoved)) {
        snprintf(errBuf, errSz, "Station removed, but failed to clean AQI history.");
        return 0;
    }
    if (aqiRemoved != NULL) *aqiRemoved = histRemoved;
    return 1;
}

/* Deletes an industry from INDUSTRY.DAT and cascades to remove its audits from AUDIT.DAT */
static int deleteIndustryById(int id, int *auditsRemoved, char *errBuf, size_t errSz) {
    IndustryUnit u;
    int indRemoved = 0, audRemoved = 0;
    if (id <= 0 || !getIndustry(id, &u)) {
        snprintf(errBuf, errSz, "Industrial unit not found.");
        return 0;
    }
    if (!filterBinaryRecords(INDUSTRY_FILE, sizeof(IndustryUnit), id, &indRemoved) || indRemoved == 0) {
        snprintf(errBuf, errSz, "Failed to remove industrial unit.");
        return 0;
    }
    if (!filterBinaryRecords(AUDIT_FILE, sizeof(AuditRecord), id, &audRemoved)) {
        snprintf(errBuf, errSz, "Industry removed, but failed to clean audit history.");
        return 0;
    }
    if (auditsRemoved != NULL) *auditsRemoved = audRemoved;
    return 1;
}

/* Updates an existing IndustryUnit's name, zone, emission limits, and penalty rate in-place */
static int updateIndustryById(int id, const char *name, const char *zone, const float limits[5], float rate, char *errBuf, size_t errSz) {
    FILE *fp;
    IndustryUnit temp;
    long idx = 0, targetIdx = -1;
    int i;

    if (id <= 0 || name == NULL || name[0] == '\0' || zone == NULL || zone[0] == '\0' || rate < 0.0f) {
        snprintf(errBuf, errSz, "Valid industry ID, name, zone, and non-negative penalty rate are required.");
        return 0;
    }
    for (i = 0; i < 5; i++) {
        if (limits[i] < 0.0f) {
            snprintf(errBuf, errSz, "Emission limits must be non-negative.");
            return 0;
        }
    }

    fp = openDataFile(INDUSTRY_FILE, "rb");
    if (fp == NULL) {
        snprintf(errBuf, errSz, "No industrial units registered yet.");
        return 0;
    }
    while (fread(&temp, sizeof(IndustryUnit), 1, fp) == 1) {
        if (temp.industryID == id) {
            targetIdx = idx;
            break;
        }
        idx++;
    }
    fclose(fp);

    if (targetIdx == -1) {
        snprintf(errBuf, errSz, "Industrial unit not found.");
        return 0;
    }

    copyBoundedStr(temp.industryName, sizeof(temp.industryName), name);
    copyBoundedStr(temp.zone, sizeof(temp.zone), zone);
    for (i = 0; i < 5; i++) temp.limits[i] = limits[i];
    temp.penaltyRate = rate;

    fp = openDataFile(INDUSTRY_FILE, "r+b");
    if (fp == NULL || fseek(fp, targetIdx * (long)sizeof(IndustryUnit), SEEK_SET) != 0 ||
        fwrite(&temp, sizeof(IndustryUnit), 1, fp) != 1) {
        if (fp != NULL) fclose(fp);
        snprintf(errBuf, errSz, "Error updating industry file.");
        return 0;
    }
    fclose(fp);
    return 1;
}

/*
   saveOrEditAQI():
   Shared persistence helper used by BOTH the interactive menus and the JSON web API.
   - If isEdit == 0: Creates a brand new AQIRecord and appends ("ab") it to AQI_DATA.DAT.
   - If isEdit == 1: Finds the byte position (targetIdx * sizeof(AQIRecord)) of the
     station's latest record, opens AQI_DATA.DAT in read+write binary mode ("r+b"),
     jumps straight to that offset with fseek(), and overwrites just that 1 record
     in-place (so file size has no fixed limit).
   Returns 1 on success (writing updated record to *outRec) or 0 with message in errBuf.
*/
static int saveOrEditAQI(int isEdit, int id, const char *date, int hours, const float vals[8], AQIRecord *outRec, char *errBuf, size_t errSz) {
    AirStation s;
    FILE *fp;
    AQIRecord rec;
    int i;

    if (!getStation(id, &s)) {
        snprintf(errBuf, errSz, "Station not found.");
        return 0;
    }
    if (date == NULL || date[0] == '\0') {
        snprintf(errBuf, errSz, "Reading date is required.");
        return 0;
    }
    if (hours < 0 || hours > 24) {
        snprintf(errBuf, errSz, "Valid hours must be between 0 and 24.");
        return 0;
    }

    if (isEdit) {
        long idx = 0, targetIdx = -1;
        AQIRecord temp;
        fp = openDataFile(AQI_FILE, "rb");
        if (fp == NULL) {
            snprintf(errBuf, errSz, "No AQI records found to edit.");
            return 0;
        }
        /* Find the index of the latest record belonging to station 'id' */
        while (fread(&temp, sizeof(AQIRecord), 1, fp) == 1) {
            if (temp.stationID == id) {
                targetIdx = idx;
                rec = temp;
            }
            idx++;
        }
        fclose(fp);

        if (targetIdx == -1) {
            snprintf(errBuf, errSz, "No existing AQI reading for this station.");
            return 0;
        }

        /* Safely copy date with guaranteed '\0' null-terminator, then recalculate AQI */
        copyBoundedStr(rec.date, sizeof(rec.date), date);
        rec.dataHours = hours;
        for (i = 0; i < 8; i++) rec.pollutants[i] = vals[i];
        calculateAQI(&rec);

        /* Seek directly to that record's byte position and overwrite it in-place */
        fp = openDataFile(AQI_FILE, "r+b");
        if (fp == NULL || fseek(fp, targetIdx * (long)sizeof(AQIRecord), SEEK_SET) != 0 ||
            fwrite(&rec, sizeof(AQIRecord), 1, fp) != 1) {
            if (fp != NULL) fclose(fp);
            snprintf(errBuf, errSz, "Error updating AQI file.");
            return 0;
        }
        fclose(fp);
    } else {
        rec.stationID = id;
        copyBoundedStr(rec.date, sizeof(rec.date), date);
        rec.dataHours = hours;
        for (i = 0; i < 8; i++) rec.pollutants[i] = vals[i];
        calculateAQI(&rec);

        /* Append new snapshot to the end of AQI_DATA.DAT */
        fp = openDataFile(AQI_FILE, "ab");
        if (fp == NULL || fwrite(&rec, sizeof(AQIRecord), 1, fp) != 1) {
            if (fp != NULL) fclose(fp);
            snprintf(errBuf, errSz, "Error opening AQI file.");
            return 0;
        }
        fclose(fp);
    }

    if (outRec != NULL) *outRec = rec;
    return 1;
}

/* Interactive CLI function: reads new pollutant values from keyboard and appends to AQI_DATA.DAT */
void recordAQI() {
    AQIRecord r;
    AirStation s;
    char err[128];
    int i;

    printf("\n--- ENTER NEW AQI READING ---\n");
    listStationIDs();
    r.stationID = readIntPrompt("Station ID: ", -1);

    if (!getStation(r.stationID, &s)) {
        printf("Error: Station not found. Register it first.\n");
        return;
    }

    printf("Date (DD-MM-YYYY): ");
    scanf("%11s", r.date);
    r.dataHours = readIntPrompt("Valid Data Hours (0-24): ", -1);

    printf("Enter pollutant values (-1 if unavailable):\n");
    for (i = 0; i < 8; i++) {
        printf("  %-5s [Range %-8s | Safe <= %.1f]: ",
               pollutantNames[i], pollutantRanges[i], safeLimits[i]);
        r.pollutants[i] = readFloatPrompt(NULL, -1.0f);
    }

    if (!saveOrEditAQI(0, r.stationID, r.date, r.dataHours, r.pollutants, &r, err, sizeof(err))) {
        printf("Error: %s\n", err);
        return;
    }

    printf("\nStation: %s (%s)\n", s.stationName, s.city);
    if (r.aqi < 0) {
        printf("AQI NOT CALCULATED (Need >= 3 pollutants, PM10/PM2.5, and >= 16 hrs).\n");
    } else {
        printf("AQI: %d (%s) | Responsible: %s | Risk Tier: %d/6\n",
               r.aqi, getCategory(r.aqi), r.responsible, getRiskTier(r.aqi));
        printf("Advisory: %s\n", getHealthAdvisory(r.aqi));
    }
}

/* Interactive CLI function: lets user update the latest stored AQI reading for a station */
void editAQIReading() {
    AQIRecord current;
    AirStation s;
    char date[12];
    char err[128];
    float vals[8];
    int id, hours, i;

    printf("\n--- EDIT / UPDATE STATION AQI READING ---\n");
    listStationIDs();
    id = readIntPrompt("Enter Station ID to edit: ", -1);

    if (!getStation(id, &s)) {
        printf("Error: Station not found.\n");
        return;
    }
    if (!getLatestAQI(id, &current)) {
        printf("No existing AQI reading for %s. Use 'Add New AQI Reading' first.\n", s.stationName);
        return;
    }

    printf("\nEditing latest reading for %s (Current AQI: %d)\n", s.stationName, current.aqi);
    printf("New Date (DD-MM-YYYY) [was %s]: ", current.date);
    scanf("%11s", date);
    printf("Valid Data Hours (0-24) [was %d]: ", current.dataHours);
    hours = readIntPrompt(NULL, -1);

    printf("Enter updated pollutant values (-1 if unavailable):\n");
    for (i = 0; i < 8; i++) {
        printf("  %-5s [Range %-8s | Safe <= %-5.1f | Old: %.1f]: ",
               pollutantNames[i], pollutantRanges[i],
               safeLimits[i], current.pollutants[i]);
        vals[i] = readFloatPrompt(NULL, -1.0f);
    }

    if (!saveOrEditAQI(1, id, date, hours, vals, &current, err, sizeof(err))) {
        printf("Error: %s\n", err);
        return;
    }

    printf("\n>>> Record Updated! New AQI for %s: ", s.stationName);
    if (current.aqi < 0) {
        printf("INSUFFICIENT DATA\n");
    } else {
        printf("%d (%s) | Culprit: %s\n",
               current.aqi, getCategory(current.aqi), current.responsible);
    }
}

/* Interactive CLI report: prints formatted table of all stations + Mumbai city average & hotspots */
void viewAQIReport() {
    FILE *fp = openDataFile(STATION_FILE, "rb");
    AirStation s;
    AQIRecord r;
    PreloadedAQI *aqiCache = NULL;
    int aqiCount = 0;
    AggregateStats stats;
    float cityAvg;

    printf("\n--- CURRENT STATION & CITY AQI REPORT ---\n");
    if (fp == NULL) {
        printf("No stations registered yet.\n");
        return;
    }

    if (!preloadLatestAQIs(&aqiCache, &aqiCount)) {
        fclose(fp);
        printf("Memory allocation failed while loading AQI readings.\n");
        return;
    }
    initAggregateStats(&stats);

    printf("%-5s %-21s %-8s %-7s %-8s %-6s %s\n",
           "ID", "Place / Station", "City", "PM10", "PM2.5", "AQI", "Status");
    printf("-------------------------------------------------------------------------\n");

    while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
        printf("%-5d %-21s %-8s ", s.stationID, s.stationName, s.city);

        if (!findPreloadedAQI(aqiCache, aqiCount, s.stationID, &r)) {
            printf("%-7s %-8s %-6s No reading\n", "N/A", "N/A", "N/A");
            continue;
        }

        printf("%-7.1f %-8.1f ", r.pollutants[0], r.pollutants[1]);

        if (r.aqi < 0) {
            printf("%-6s Insufficient\n", "N/A");
        } else {
            printf("%-6d %s\n", r.aqi, getCategory(r.aqi));
            updateAggregateStats(&stats, s.stationName, r.aqi);
        }
    }
    fclose(fp);
    free(aqiCache);

    printf("-------------------------------------------------------------------------\n");
    printf("CPCB Safe Limits: PM10 <= 100 (Range 0-430+) | PM2.5 <= 60 (Range 0-250+)\n");
    if (stats.validCount >= 1) {
        cityAvg = stats.totalAQI / stats.validCount;
        printf("Multi-City Average AQI (%d places): %.2f (%s)\n",
               stats.validCount, cityAvg, getCategory((int)(cityAvg + 0.5)));
        printf("Cleanest Area: %s (%d) | Worst Hotspot: %s (%d) | Above Safe (>100): %d\n",
               stats.cleanestName, stats.minAQI, stats.worstName, stats.maxAQI, stats.aboveSafe);
        printf("City Advisory: %s\n", getHealthAdvisory((int)(cityAvg + 0.5)));
    } else {
        printf("Summary: No valid stations found.\n");
    }
}

/* Interactive CLI breakdown: prints all 8 pollutants, +/- safe limit deviation, and sub-indices */
void viewDetailedAQI() {
    int id, i;
    float diff;
    AirStation s;
    AQIRecord r;

    printf("\n--- DETAILED STATION AQI & SAFE LIMIT CHECK ---\n");
    listStationIDs();
    id = readIntPrompt("Enter Station ID: ", -1);

    if (!getStation(id, &s) || !getLatestAQI(id, &r)) {
        printf("Station or AQI reading not found.\n");
        return;
    }

    printf("\nPlace: %s, %s | Date: %s | Hours: %d\n",
           s.stationName, s.city, r.date, r.dataHours);
    printf("%-9s %-10s %-10s %-10s %-12s %s\n",
           "Pollutant", "Reading", "Range", "Safe Lim", "Diff (+/-)", "Sub-Index");
    printf("-------------------------------------------------------------------\n");

    for (i = 0; i < 8; i++) {
        printf("%-9s ", pollutantNames[i]);
        if (r.pollutants[i] < 0) {
            printf("%-10s %-10s %-10.1f %-12s N/A\n",
                   "N/A", pollutantRanges[i], safeLimits[i], "N/A");
        } else {
            diff = r.pollutants[i] - safeLimits[i];
            printf("%-10.2f %-10s %-10.1f %+-12.2f %d\n",
                   r.pollutants[i], pollutantRanges[i],
                   safeLimits[i], diff, r.subIndex[i]);
        }
    }

    printf("-------------------------------------------------------------------\n");
    printf("Note: '+' in Diff means ABOVE safe limit; '-' means BELOW safe limit.\n");
    if (r.aqi < 0) {
        printf("Final AQI: INSUFFICIENT DATA\n");
    } else {
        printf("Final AQI: %d (%s) | Culprit Pollutant: %s | Risk Tier: %d/6\n",
               r.aqi, getCategory(r.aqi), r.responsible, getRiskTier(r.aqi));
        printf("Health Advisory: %s\n", getHealthAdvisory(r.aqi));
    }
}

/* Interactive CLI history log: scans all records in AQI_DATA.DAT for one station and computes trend */
void viewStationHistory() {
    int id, count = 0, validCount = 0;
    int firstAQI = -1, lastAQI = -1, minAQI = 9999, maxAQI = -1;
    float sumAQI = 0.0;
    AirStation s;
    AQIRecord r;
    FILE *fp;
    const char *trend = "Insufficient";

    printf("\n--- HISTORICAL STATION AQI LOG & TREND ---\n");
    listStationIDs();
    id = readIntPrompt("Enter Station ID: ", -1);

    if (!getStation(id, &s)) {
        printf("Error: Station not found.\n");
        return;
    }

    fp = openDataFile(AQI_FILE, "rb");
    if (fp == NULL) {
        printf("No historical records found.\n");
        return;
    }

    printf("\nHistory Place: %s, %s\n", s.stationName, s.city);
    printf("%-12s %-7s %-8s %-6s %-13s %s\n",
           "Date", "PM10", "PM2.5", "AQI", "Status", "Culprit");
    printf("-----------------------------------------------------------------\n");

    while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
        if (r.stationID == id) {
            count++;
            printf("%-12s %-7.1f %-8.1f ", r.date, r.pollutants[0], r.pollutants[1]);
            if (r.aqi < 0) {
                printf("%-6s %-13s %s\n", "N/A", "Insufficient", "NONE");
            } else {
                printf("%-6d %-13s %s\n", r.aqi, getCategory(r.aqi), r.responsible);
                if (firstAQI == -1) firstAQI = r.aqi;
                lastAQI = r.aqi;
                if (r.aqi < minAQI) minAQI = r.aqi;
                if (r.aqi > maxAQI) maxAQI = r.aqi;
                sumAQI += r.aqi;
                validCount++;
            }
        }
    }
    fclose(fp);

    printf("-----------------------------------------------------------------\n");
    trend = computeTrendLabel(validCount, firstAQI, lastAQI);

    if (validCount > 0) {
        printf("History Summary: Records=%d | Min=%d | Max=%d | Avg=%.1f | Trend=%s\n",
               count, minAQI, maxAQI, sumAQI / validCount, trend);
    } else {
        printf("No valid historical AQI readings found for %s.\n", s.stationName);
    }
}

/* ---------------- INDUSTRIAL EMISSION AUDITOR ---------------- */

/* Interactive CLI function: registers a new factory and its 5 emission limits into INDUSTRY.DAT */
void addIndustry() {
    IndustryUnit u, temp;
    FILE *fp;
    int i;

    printf("\n--- REGISTER INDUSTRIAL UNIT ---\n");
    listIndustryIDs();
    u.industryID = readIntPrompt("New Industry ID: ", -1);
    if (u.industryID <= 0) {
        printf("Error: Industry ID must be positive.\n");
        return;
    }

    if (getIndustry(u.industryID, &temp)) {
        printf("Error: Industry ID already exists.\n");
        return;
    }

    printf("Industry Name: ");
    scanf(" %29[^\n]", u.industryName);
    printf("Industrial Zone: ");
    scanf(" %24[^\n]", u.zone);

    printf("Enter permissible emission limits (Standard: PM10=100, PM2.5=60):\n");
    for (i = 0; i < 5; i++) {
        printf("  %s limit: ", indPollutants[i]);
        u.limits[i] = readFloatPrompt(NULL, 0.0f);
    }
    u.penaltyRate = readFloatPrompt("Penalty rate per unit excess: ", 0.0f);

    fp = openDataFile(INDUSTRY_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening industry file.\n");
        return;
    }
    fwrite(&u, sizeof(IndustryUnit), 1, fp);
    fclose(fp);

    printf("Industrial unit registered successfully.\n");
}

/* Interactive CLI function: updates an existing industry's limits & penalty rate */
static void editIndustryMenu() {
    IndustryUnit u;
    char name[30], zone[25], err[128];
    float limits[5], rate;
    int id, i;

    printf("\n--- UPDATE INDUSTRIAL UNIT ---\n");
    listIndustryIDs();
    id = readIntPrompt("Industry ID to edit: ", -1);
    if (!getIndustry(id, &u)) {
        printf("Error: Industrial unit not found.\n");
        return;
    }

    printf("New Name [was %s]: ", u.industryName);
    scanf(" %29[^\n]", name);
    printf("New Zone [was %s]: ", u.zone);
    scanf(" %24[^\n]", zone);
    for (i = 0; i < 5; i++) {
        printf("  %s limit [was %.1f]: ", indPollutants[i], u.limits[i]);
        limits[i] = readFloatPrompt(NULL, u.limits[i]);
    }
    printf("Penalty rate [was %.1f]: ", u.penaltyRate);
    rate = readFloatPrompt(NULL, u.penaltyRate);

    if (!updateIndustryById(id, name, zone, limits, rate, err, sizeof(err))) {
        printf("Error: %s\n", err);
    } else {
        printf("Industrial unit updated successfully.\n");
    }
}

/* Interactive CLI function: deletes a station (and its AQI history) */
static void deleteStationMenu() {
    char err[128];
    int id, removed = 0;
    printf("\n--- DELETE AIR STATION ---\n");
    listStationIDs();
    id = readIntPrompt("Station ID to delete: ", -1);
    if (!deleteStationById(id, &removed, err, sizeof(err))) {
        printf("Error: %s\n", err);
    } else {
        printf("Station %d deleted (%d AQI history records removed).\n", id, removed);
    }
}

/* Interactive CLI function: deletes an industrial unit (and its audit logs) */
static void deleteIndustryMenu() {
    char err[128];
    int id, removed = 0;
    printf("\n--- DELETE INDUSTRIAL UNIT ---\n");
    listIndustryIDs();
    id = readIntPrompt("Industry ID to delete: ", -1);
    if (!deleteIndustryById(id, &removed, err, sizeof(err))) {
        printf("Error: %s\n", err);
    } else {
        printf("Industry %d deleted (%d audit records removed).\n", id, removed);
    }
}

/* Interactive CLI function: compares measured factory emissions against limits and saves to AUDIT.DAT */
void auditIndustry() {
    IndustryUnit u;
    AuditRecord a;
    FILE *fp;
    int i;
    float excess = 0.0, diff;

    printf("\n--- INDUSTRIAL EMISSION AUDIT ---\n");
    listIndustryIDs();
    a.industryID = readIntPrompt("Industry ID: ", -1);

    if (!getIndustry(a.industryID, &u)) {
        printf("Error: Industrial unit not found.\n");
        return;
    }

    printf("Audit Date (DD-MM-YYYY): ");
    scanf("%11s", a.date);

    printf("Enter measured emissions:\n");
    for (i = 0; i < 5; i++) {
        printf("  %s (Limit <= %.1f): ", indPollutants[i], u.limits[i]);
        a.measured[i] = readFloatPrompt(NULL, 0.0f);

        diff = a.measured[i] - u.limits[i];
        printf("     -> Deviation: %+.2f\n", diff);
        if (diff > 0.0) {
            excess += diff;
        }
    }

    a.totalExcess = excess;
    a.violation = (excess > 0.0) ? 1 : 0;
    a.simulatedPenalty = excess * u.penaltyRate;

    fp = openDataFile(AUDIT_FILE, "ab");
    if (fp == NULL) {
        printf("Error opening audit file.\n");
        return;
    }
    fwrite(&a, sizeof(AuditRecord), 1, fp);
    fclose(fp);

    printf("\nIndustry: %s (%s)\n", u.industryName, u.zone);
    if (a.violation == 1) {
        printf("!!! VIOLATION DETECTED !!!\n");
        printf("Total Excess: +%.2f | Penalty: %.2f\n", a.totalExcess, a.simulatedPenalty);
    } else {
        printf("Status: CLEAR (Within emission limits)\n");
    }
}

/* Interactive CLI ledger: prints all historical factory inspections stored in AUDIT.DAT */
void viewAuditAlerts() {
    FILE *fp = openDataFile(AUDIT_FILE, "rb");
    AuditRecord a;
    IndustryUnit *indCache = NULL;
    int indCount = 0;

    printf("\n--- INDUSTRIAL AUDIT ALERTS ---\n");
    if (fp == NULL) {
        printf("No audits recorded yet.\n");
        return;
    }

    if (!preloadIndustries(&indCache, &indCount)) {
        fclose(fp);
        printf("Memory allocation failed while loading industrial units.\n");
        return;
    }

    printf("%-5s %-22s %-12s %-11s %-10s %s\n",
           "ID", "Industry", "Date", "Status", "Excess", "Penalty");
    printf("------------------------------------------------------------------------\n");

    while (fread(&a, sizeof(AuditRecord), 1, fp) == 1) {
        printf("%-5d %-22s %-12s ",
               a.industryID,
               findPreloadedIndustryName(indCache, indCount, a.industryID),
               a.date);
        if (a.violation == 1)
            printf("%-11s +%-9.2f %.2f\n", "VIOLATION", a.totalExcess, a.simulatedPenalty);
        else
            printf("%-11s %-10s 0.00\n", "CLEAR", "0.00");
    }
    fclose(fp);
    free(indCache);
}

/* ---------------- MENUS & MAIN ---------------- */

/* Terminal menu for Government/Municipal officials (full read + write access) */
void officialMenu() {
    int choice;
    do {
        printf("\n================ OFFICIAL / GOVT DASHBOARD ================\n");
        printf("1. View Current Mumbai AQI Report (City Avg + Hotspots)\n");
        printf("2. View Detailed Place AQI (Ranges, +/- Limits & Advisory)\n");
        printf("3. Edit / Update Latest Place AQI Reading\n");
        printf("4. Add New AQI Reading (Appends to History)\n");
        printf("5. Register New Air Station\n");
        printf("6. Register Industrial Unit\n");
        printf("7. Run Industrial Emission Audit\n");
        printf("8. View Industrial Audit Alerts\n");
        printf("9. View Station Historical AQI Log & Trend\n");
        printf("10. Edit Industrial Unit Limits\n");
        printf("11. Delete Air Station\n");
        printf("12. Delete Industrial Unit\n");
        printf("13. Logout\n");
        choice = readIntPrompt("Choose option: ", 13);

        switch (choice) {
            case 1:  viewAQIReport(); break;
            case 2:  viewDetailedAQI(); break;
            case 3:  editAQIReading(); break;
            case 4:  recordAQI(); break;
            case 5:  addStation(); break;
            case 6:  addIndustry(); break;
            case 7:  auditIndustry(); break;
            case 8:  viewAuditAlerts(); break;
            case 9:  viewStationHistory(); break;
            case 10: editIndustryMenu(); break;
            case 11: deleteStationMenu(); break;
            case 12: deleteIndustryMenu(); break;
            case 13: printf("Logged out.\n"); break;
            default: printf("Invalid option.\n");
        }
    } while (choice != 13);
}

/* Terminal menu for public citizens (read-only access to reports, health plans, and alerts) */
void publicMenu() {
    int choice;
    do {
        printf("\n================== PUBLIC / USER DASHBOARD ==================\n");
        printf("1. View Current Mumbai AQI Report (City Avg + Hotspots)\n");
        printf("2. View Detailed Place AQI (Ranges, +/- Limits & Advisory)\n");
        printf("3. View Industrial Emission Alerts\n");
        printf("4. View Station Historical AQI Log & Trend\n");
        printf("5. Back to Main Menu\n");
        choice = readIntPrompt("Choose option: ", 5);

        switch (choice) {
            case 1: viewAQIReport(); break;
            case 2: viewDetailedAQI(); break;
            case 3: viewAuditAlerts(); break;
            case 4: viewStationHistory(); break;
            case 5: break;
            default: printf("Invalid option.\n");
        }
    } while (choice != 5);
}

/* ---------------- JSON API & SELF-TEST LAYER (USED BY Server.java) ---------------- */

/* Reads OFFICIAL_PASSWORD from the OS environment, or falls back to "AIR2026" */
const char* getOfficialPassword() {
    const char *envPass = getenv("OFFICIAL_PASSWORD");
    if (envPass != NULL && envPass[0] != '\0') {
        return envPass;
    }
    return DEFAULT_OFFICIAL_PASSWORD;
}

/*
   printJsonStr():
   Prints a C string wrapped in double quotes "..." with special characters escaped
   (\", \\, \n, \r, \t) so that the JSON output is always valid for JavaScript/Java.
*/
static void printJsonStr(const char *s) {
    putchar('"');
    for (; *s; s++) {
        unsigned char c = (unsigned char)*s;
        if (c == '"') printf("\\\"");
        else if (c == '\\') printf("\\\\");
        else if (c == '\n') printf("\\n");
        else if (c == '\r') printf("\\r");
        else if (c == '\t') printf("\\t");
        else if (c < 0x20) printf("\\u%04x", c);
        else putchar(c);
    }
    putchar('"');
}

/* Uniform JSON error emitter shared by all JSON API handlers */
static void printJsonError(const char *msg) {
    printf("{\"ok\":false,\"error\":");
    printJsonStr(msg);
    printf("}\n");
}

/* Verifies password via strcmp() == 0 (returns 1 if matched, 0 otherwise) */
static int checkAuth(const char *pass) {
    return pass != NULL && strcmp(pass, getOfficialPassword()) == 0;
}

/* Case-insensitive string equality helper (for city filter matching like "delhi" == "Delhi") */
static int strEqualsIgnoreCase(const char *a, const char *b) {
    if (a == NULL || b == NULL) return 0;
    while (*a && *b) {
        unsigned char ca = (unsigned char)*a;
        unsigned char cb = (unsigned char)*b;
        if (ca >= 'A' && ca <= 'Z') ca += 32;
        if (cb >= 'A' && cb <= 'Z') cb += 32;
        if (ca != cb) return 0;
        a++; b++;
    }
    return *a == '\0' && *b == '\0';
}

typedef struct {
    char city[25];
    int stationCount;
    AggregateStats stats;
} CityStat;

/*
   Handles `--json report [city]`:
   Emits filtered stations, ALL available cities, per-city summaries (citySummaries),
   plus aggregate average, cleanest/worst hotspot, and advisory for the active filter.
*/
static void jsonReport(const char *cityFilter) {
    FILE *fp = openDataFile(STATION_FILE, "rb");
    PreloadedAQI *aqiCache = NULL;
    int aqiCount = 0;
    AirStation s;
    AQIRecord r;
    CityStat cities[64];
    AggregateStats globalStats;
    int cityCount = 0;
    int hasFilter = (cityFilter != NULL && cityFilter[0] != '\0' && !strEqualsIgnoreCase(cityFilter, "ALL"));
    int first = 1, i;

    if (!preloadLatestAQIs(&aqiCache, &aqiCount)) {
        if (fp != NULL) fclose(fp);
        printJsonError("Memory allocation failed while loading AQI records.");
        return;
    }
    initAggregateStats(&globalStats);

    printf("{\"stations\":[");
    if (fp != NULL) {
        while (fread(&s, sizeof(AirStation), 1, fp) == 1) {
            int hasReading = findPreloadedAQI(aqiCache, aqiCount, s.stationID, &r);
            int cIdx = -1;

            /* Record per-city stats across ALL cities regardless of active filter */
            for (i = 0; i < cityCount; i++) {
                if (strEqualsIgnoreCase(cities[i].city, s.city)) {
                    cIdx = i;
                    break;
                }
            }
            if (cIdx == -1 && cityCount < 64) {
                cIdx = cityCount++;
                snprintf(cities[cIdx].city, sizeof(cities[cIdx].city), "%s", s.city);
                cities[cIdx].stationCount = 0;
                initAggregateStats(&cities[cIdx].stats);
            }
            if (cIdx != -1) {
                cities[cIdx].stationCount++;
                if (hasReading && r.aqi >= 0) {
                    updateAggregateStats(&cities[cIdx].stats, s.stationName, r.aqi);
                }
            }

            if (hasFilter && !strEqualsIgnoreCase(s.city, cityFilter)) {
                continue;
            }

            if (!first) putchar(',');
            first = 0;

            printf("{\"id\":%d,\"place\":", s.stationID);
            printJsonStr(s.stationName);
            printf(",\"city\":");
            printJsonStr(s.city);

            if (!hasReading) {
                printf(",\"pm10\":null,\"pm25\":null,\"aqi\":null,\"status\":\"No reading\"}");
            } else {
                printf(",\"pm10\":%.1f,\"pm25\":%.1f,", r.pollutants[0], r.pollutants[1]);
                if (r.aqi < 0) {
                    printf("\"aqi\":null,\"status\":\"Insufficient\"}");
                } else {
                    const char *cat = getCategory(r.aqi);
                    printf("\"aqi\":%d,\"status\":", r.aqi);
                    printJsonStr(cat);
                    putchar('}');
                    updateAggregateStats(&globalStats, s.stationName, r.aqi);
                }
            }
        }
        fclose(fp);
    }
    free(aqiCache);

    printf("],\"cities\":[");
    for (i = 0; i < cityCount; i++) {
        if (i > 0) putchar(',');
        printJsonStr(cities[i].city);
    }

    printf("],\"citySummaries\":[");
    for (i = 0; i < cityCount; i++) {
        AggregateStats *cs = &cities[i].stats;
        if (i > 0) putchar(',');
        printf("{\"city\":");
        printJsonStr(cities[i].city);
        printf(",\"stationCount\":%d,\"validCount\":%d,\"aboveSafe\":%d",
               cities[i].stationCount, cs->validCount, cs->aboveSafe);
        if (cs->validCount > 0) {
            float avg = cs->totalAQI / cs->validCount;
            int rnd = (int)(avg + 0.5f);
            printf(",\"averageAqi\":%.2f,\"category\":", avg);
            printJsonStr(getCategory(rnd));
            printf(",\"cleanest\":{\"name\":");
            printJsonStr(cs->cleanestName);
            printf(",\"aqi\":%d},\"worst\":{\"name\":", cs->minAQI);
            printJsonStr(cs->worstName);
            printf(",\"aqi\":%d}}", cs->maxAQI);
        } else {
            printf(",\"averageAqi\":null,\"category\":\"Insufficient\"}");
        }
    }

    printf("],\"validCount\":%d,\"aboveSafe\":%d", globalStats.validCount, globalStats.aboveSafe);

    if (globalStats.validCount >= 1) {
        float cityAvg = globalStats.totalAQI / globalStats.validCount;
        int rounded = (int)(cityAvg + 0.5f);
        printf(",\"cityAverage\":%.2f,\"cityCategory\":", cityAvg);
        printJsonStr(getCategory(rounded));
        printf(",\"cleanest\":{\"name\":");
        printJsonStr(globalStats.cleanestName);
        printf(",\"aqi\":%d},\"worst\":{\"name\":", globalStats.minAQI);
        printJsonStr(globalStats.worstName);
        printf(",\"aqi\":%d},\"advisory\":", globalStats.maxAQI);
        printJsonStr(getHealthAdvisory(rounded));
    } else {
        printf(",\"cityAverage\":null");
    }
    printf("}\n");
}

/* Handles `--json detail <id>`: emits all 8 pollutants, safe limits, deviations, and health advisory */
static void jsonDetail(int id) {
    AirStation s;
    AQIRecord r;
    int i;

    if (!getStation(id, &s) || !getLatestAQI(id, &r)) {
        printf("{\"found\":false,\"error\":\"Station or AQI reading not found.\"}\n");
        return;
    }

    printf("{\"found\":true,\"station\":{\"id\":%d,\"place\":", s.stationID);
    printJsonStr(s.stationName);
    printf(",\"city\":");
    printJsonStr(s.city);
    printf("},\"date\":");
    printJsonStr(r.date);
    printf(",\"hours\":%d,\"pollutants\":[", r.dataHours);

    for (i = 0; i < 8; i++) {
        if (i > 0) putchar(',');
        printf("{\"name\":");
        printJsonStr(pollutantNames[i]);
        printf(",\"range\":");
        printJsonStr(pollutantRanges[i]);
        printf(",\"limit\":%.1f", safeLimits[i]);
        if (r.pollutants[i] < 0) {
            printf(",\"value\":null,\"diff\":null,\"subIndex\":null}");
        } else {
            float diff = r.pollutants[i] - safeLimits[i];
            printf(",\"value\":%.2f,\"diff\":%.2f,\"subIndex\":%d}",
                   r.pollutants[i], diff, r.subIndex[i]);
        }
    }

    printf("],\"finalAqi\":%d", r.aqi);
    if (r.aqi < 0) {
        printf(",\"category\":\"Insufficient\",\"culprit\":\"NONE\",\"riskTier\":0,\"advisory\":\"Insufficient data for CPCB AQI calculation.\"}");
    } else {
        printf(",\"category\":");
        printJsonStr(getCategory(r.aqi));
        printf(",\"culprit\":");
        printJsonStr(r.responsible);
        printf(",\"riskTier\":%d,\"advisory\":", getRiskTier(r.aqi));
        printJsonStr(getHealthAdvisory(r.aqi));
        putchar('}');
    }
    putchar('\n');
}

/* Handles `--json history <id>`: emits chronological records + min/max/avg/trend for one station */
static void jsonHistory(int id) {
    AirStation s;
    AQIRecord r;
    FILE *fp;
    int first = 1, count = 0, validCount = 0;
    int firstAQI = -1, lastAQI = -1, minAQI = 9999, maxAQI = -1;
    float sumAQI = 0.0f;
    const char *trend = "Insufficient";

    if (!getStation(id, &s)) {
        printf("{\"found\":false,\"error\":\"Station not found.\"}\n");
        return;
    }

    printf("{\"found\":true,\"station\":{\"id\":%d,\"place\":", s.stationID);
    printJsonStr(s.stationName);
    printf(",\"city\":");
    printJsonStr(s.city);
    printf("},\"records\":[");

    fp = openDataFile(AQI_FILE, "rb");
    if (fp != NULL) {
        while (fread(&r, sizeof(AQIRecord), 1, fp) == 1) {
            if (r.stationID == id) {
                count++;
                if (!first) putchar(',');
                first = 0;
                printf("{\"date\":");
                printJsonStr(r.date);
                printf(",\"pm10\":%.1f,\"pm25\":%.1f", r.pollutants[0], r.pollutants[1]);
                if (r.aqi < 0) {
                    printf(",\"aqi\":null,\"category\":\"Insufficient\",\"culprit\":\"NONE\"}");
                } else {
                    printf(",\"aqi\":%d,\"category\":", r.aqi);
                    printJsonStr(getCategory(r.aqi));
                    printf(",\"culprit\":");
                    printJsonStr(r.responsible);
                    putchar('}');
                    if (firstAQI == -1) firstAQI = r.aqi;
                    lastAQI = r.aqi;
                    if (r.aqi < minAQI) minAQI = r.aqi;
                    if (r.aqi > maxAQI) maxAQI = r.aqi;
                    sumAQI += r.aqi;
                    validCount++;
                }
            }
        }
        fclose(fp);
    }

    trend = computeTrendLabel(validCount, firstAQI, lastAQI);

    printf("],\"count\":%d,\"validCount\":%d", count, validCount);
    if (validCount > 0) {
        printf(",\"min\":%d,\"max\":%d,\"avg\":%.1f,\"trend\":", minAQI, maxAQI, sumAQI / validCount);
        printJsonStr(trend);
    }
    printf("}\n");
}

/* Handles `--json alerts`: emits all factory audit records plus total violation count & penalty */
static void jsonAlerts() {
    FILE *fp = openDataFile(AUDIT_FILE, "rb");
    IndustryUnit *indCache = NULL;
    int indCount = 0;
    AuditRecord a;
    int first = 1, violations = 0;
    float totalPenalty = 0.0f;

    if (!preloadIndustries(&indCache, &indCount)) {
        if (fp != NULL) fclose(fp);
        printJsonError("Memory allocation failed while loading industrial units.");
        return;
    }

    printf("{\"alerts\":[");
    if (fp != NULL) {
        while (fread(&a, sizeof(AuditRecord), 1, fp) == 1) {
            const char *indName = findPreloadedIndustryName(indCache, indCount, a.industryID);
            if (!first) putchar(',');
            first = 0;
            printf("{\"industryId\":%d,\"name\":", a.industryID);
            printJsonStr(indName);
            printf(",\"date\":");
            printJsonStr(a.date);
            printf(",\"status\":%s,\"excess\":%.2f,\"penalty\":%.2f}",
                   a.violation == 1 ? "\"VIOLATION\"" : "\"CLEAR\"",
                   a.violation == 1 ? a.totalExcess : 0.0f,
                   a.violation == 1 ? a.simulatedPenalty : 0.0f);
            if (a.violation == 1) {
                violations++;
                totalPenalty += a.simulatedPenalty;
            }
        }
        fclose(fp);
    }
    free(indCache);
    printf("],\"violations\":%d,\"totalPenalty\":%.2f}\n", violations, totalPenalty);
}

/* Handles `--json industries <pass>`: returns registered factories + limits for Official Mode */
static void jsonIndustries() {
    FILE *fp = openDataFile(INDUSTRY_FILE, "rb");
    IndustryUnit u;
    int first = 1;

    printf("{\"ok\":true,\"industries\":[");
    if (fp != NULL) {
        while (fread(&u, sizeof(IndustryUnit), 1, fp) == 1) {
            if (!first) putchar(',');
            first = 0;
            printf("{\"id\":%d,\"name\":", u.industryID);
            printJsonStr(u.industryName);
            printf(",\"zone\":");
            printJsonStr(u.zone);
            printf(",\"limits\":[%.1f,%.1f,%.1f,%.1f,%.1f],\"penaltyRate\":%.2f}",
                   u.limits[0], u.limits[1], u.limits[2], u.limits[3], u.limits[4], u.penaltyRate);
        }
        fclose(fp);
    }
    printf("]}\n");
}

/* Handles `--json add-station <pass> <id> <name> <city>`: validates and saves a new station */
static void jsonAddStation(int id, const char *name, const char *city) {
    AirStation s, temp;
    FILE *fp;
    if (id <= 0 || name == NULL || name[0] == '\0' || city == NULL || city[0] == '\0') {
        printJsonError("Valid station ID, name, and city are required.");
        return;
    }
    if (getStation(id, &temp)) {
        printJsonError("Station ID already exists.");
        return;
    }
    s.stationID = id;
    copyBoundedStr(s.stationName, sizeof(s.stationName), name);
    copyBoundedStr(s.city, sizeof(s.city), city);

    fp = openDataFile(STATION_FILE, "ab");
    if (fp == NULL) {
        printJsonError("Error opening station file.");
        return;
    }
    fwrite(&s, sizeof(AirStation), 1, fp);
    fclose(fp);
    printf("{\"ok\":true}\n");
}

/* Handles `--json add-aqi` and `--json edit-aqi`: delegates to saveOrEditAQI() and prints JSON */
static void jsonSaveAQI(int isEdit, int id, const char *date, int hours, float vals[8]) {
    AQIRecord rec;
    char err[128];
    if (!saveOrEditAQI(isEdit, id, date, hours, vals, &rec, err, sizeof(err))) {
        printJsonError(err);
        return;
    }
    printf("{\"ok\":true,\"aqi\":%d}\n", rec.aqi);
}

/*
   Handles `--json sync-batch <pass> <date> <hours> <id1> <8 values> [<id2> <8 values> ...]`:
   Updates (or inserts) readings for ALL stations in a single process call instead of
   launching the C program 10 separate times. Each station occupies 9 argv items.
*/
static void jsonSyncBatch(const char *date, int hours, int count, char *argv[], int startIdx) {
    int i, j, updated = 0;
    if (hours < 0 || hours > 24 || count <= 0) {
        printJsonError("Invalid batch hours or station count.");
        return;
    }
    printf("{\"ok\":true,\"results\":[");
    for (i = 0; i < count; i++) {
        int id = 0, isEdit = 0;
        float vals[8];
        AQIRecord rec, existing;
        char err[128];
        int base = startIdx + i * 9; /* 1 ID + 8 pollutant values = 9 arguments per station */
        if (!parseStrictInt(argv[base], &id) || id <= 0) {
            continue;
        }
        for (j = 0; j < 8; j++) {
            if (!parseStrictFloat(argv[base + 1 + j], &vals[j])) {
                vals[j] = -1.0f;
            }
        }
        isEdit = getLatestAQI(id, &existing);
        if (saveOrEditAQI(isEdit, id, date, hours, vals, &rec, err, sizeof(err))) {
            if (updated > 0) putchar(',');
            printf("{\"id\":%d,\"aqi\":%d}", id, rec.aqi);
            updated++;
        }
    }
    printf("],\"updated\":%d}\n", updated);
}

/* Handles `--json add-industry ...`: validates limits/rate and registers a new factory */
static void jsonAddIndustry(int id, const char *name, const char *zone, float limits[5], float rate) {
    IndustryUnit u, temp;
    FILE *fp;
    int i;
    if (id <= 0 || name == NULL || name[0] == '\0' || zone == NULL || zone[0] == '\0' || rate < 0.0f) {
        printJsonError("Valid industry ID, name, zone, and non-negative penalty rate are required.");
        return;
    }
    for (i = 0; i < 5; i++) {
        if (limits[i] < 0.0f) {
            printJsonError("Emission limits must be non-negative.");
            return;
        }
    }
    if (getIndustry(id, &temp)) {
        printJsonError("Industry ID already exists.");
        return;
    }
    u.industryID = id;
    copyBoundedStr(u.industryName, sizeof(u.industryName), name);
    copyBoundedStr(u.zone, sizeof(u.zone), zone);
    for (i = 0; i < 5; i++) u.limits[i] = limits[i];
    u.penaltyRate = rate;

    fp = openDataFile(INDUSTRY_FILE, "ab");
    if (fp == NULL) {
        printJsonError("Error opening industry file.");
        return;
    }
    fwrite(&u, sizeof(IndustryUnit), 1, fp);
    fclose(fp);
    printf("{\"ok\":true}\n");
}

/* Handles `--json edit-industry ...`: updates limits & penalty rate in INDUSTRY.DAT */
static void jsonEditIndustry(int id, const char *name, const char *zone, float limits[5], float rate) {
    char err[128];
    if (!updateIndustryById(id, name, zone, limits, rate, err, sizeof(err))) {
        printJsonError(err);
        return;
    }
    printf("{\"ok\":true}\n");
}

/* Handles `--json delete-station <pass> <id>`: deletes station & cascades AQI history */
static void jsonDeleteStation(int id) {
    char err[128];
    int removed = 0;
    if (!deleteStationById(id, &removed, err, sizeof(err))) {
        printJsonError(err);
        return;
    }
    printf("{\"ok\":true,\"removedHistory\":%d}\n", removed);
}

/* Handles `--json delete-industry <pass> <id>`: deletes industry & cascades audit logs */
static void jsonDeleteIndustry(int id) {
    char err[128];
    int removed = 0;
    if (!deleteIndustryById(id, &removed, err, sizeof(err))) {
        printJsonError(err);
        return;
    }
    printf("{\"ok\":true,\"removedAudits\":%d}\n", removed);
}

/* Handles `--json audit <pass> <id> <date> <m0..m4>`: computes excess & penalty and saves to AUDIT.DAT */
static void jsonAudit(int id, const char *date, float measured[5]) {
    IndustryUnit u;
    AuditRecord a;
    FILE *fp;
    int i;
    float excess = 0.0f;

    if (!getIndustry(id, &u)) {
        printJsonError("Industrial unit not found.");
        return;
    }
    for (i = 0; i < 5; i++) {
        if (measured[i] < 0.0f) {
            printJsonError("Measured emissions must be non-negative.");
            return;
        }
    }
    a.industryID = id;
    copyBoundedStr(a.date, sizeof(a.date), date);
    for (i = 0; i < 5; i++) {
        a.measured[i] = measured[i];
        float diff = measured[i] - u.limits[i];
        if (diff > 0.0f) excess += diff;
    }
    a.totalExcess = excess;
    a.violation = (excess > 0.0f) ? 1 : 0;
    a.simulatedPenalty = excess * u.penaltyRate;

    fp = openDataFile(AUDIT_FILE, "ab");
    if (fp == NULL) {
        printJsonError("Error opening audit file.");
        return;
    }
    fwrite(&a, sizeof(AuditRecord), 1, fp);
    fclose(fp);
    printf("{\"ok\":true,\"violation\":%s,\"excess\":%.2f,\"penalty\":%.2f}\n",
           a.violation ? "true" : "false", a.totalExcess, a.simulatedPenalty);
}

/*
   runSelfTests():
   Runs built-in automated unit tests (`./aqi_system --test`) to verify AQI formulas,
   CPCB validity rules, and strict numeric parsing without touching any .DAT files.
*/
static int runSelfTests() {
    int passed = 0, failed = 0;
    AQIRecord r;
    int tmpInt = 0;
    float tmpFloat = 0.0f;
    char smallBuf[6];

    /* 1. Sub-index breakpoint tests across CPCB bands */
    if (subIndexForPollutant(0, 50.0f) == 50) passed++; else failed++;
    if (subIndexForPollutant(1, 60.0f) == 100) passed++; else failed++;
    if (subIndexForPollutant(1, 250.0f) == 400) passed++; else failed++;
    if (subIndexForPollutant(0, 999.0f) == 500) passed++; else failed++;
    if (subIndexForPollutant(0, -1.0f) == -1) passed++; else failed++;

    /* 2. CPCB validity rule tests (<16h, <3 pollutants, no PM, valid) */
    memset(&r, 0, sizeof(r));
    for (int i = 0; i < 8; i++) r.pollutants[i] = -1.0f;
    r.pollutants[0] = 54.0f; r.pollutants[1] = 33.0f; r.pollutants[2] = 22.0f;
    r.dataHours = 15; /* Invalid: < 16 hours */
    calculateAQI(&r);
    if (r.aqi == -1) passed++; else failed++;

    r.dataHours = 24;
    r.pollutants[0] = -1.0f; r.pollutants[1] = -1.0f; r.pollutants[3] = 38.0f; r.pollutants[4] = 0.7f;
    calculateAQI(&r); /* Invalid: neither PM10 nor PM2.5 present */
    if (r.aqi == -1) passed++; else failed++;

    r.pollutants[0] = 54.0f; r.pollutants[1] = 33.0f; r.pollutants[2] = 22.0f;
    calculateAQI(&r); /* Valid: 3 pollutants, PM present, 24 hours -> AQI 54 (PM10) */
    if (r.aqi == 54 && strcmp(r.responsible, "PM10") == 0) passed++; else failed++;

    /* 3. Strict numeric parser & struct layout alignment tests */
    if (!parseStrictInt("abc", &tmpInt) && !parseStrictInt("12x", &tmpInt) &&
        parseStrictInt("101", &tmpInt) && tmpInt == 101) passed++; else failed++;
    if (!parseStrictFloat("nan", &tmpFloat) && !parseStrictFloat("1.5x", &tmpFloat) &&
        parseStrictFloat("62.5", &tmpFloat)) passed++; else failed++;
    if (sizeof(AirStation) <= 512 && sizeof(AQIRecord) <= 512 &&
        sizeof(IndustryUnit) <= 512 && sizeof(AuditRecord) <= 512) passed++; else failed++;

    /* 4. Band table parity & safe string/trend helpers */
    if (getRiskTier(-1) == 0 && getRiskTier(50) == 1 && getRiskTier(51) == 2 &&
        getRiskTier(450) == 6 && strcmp(getCategory(350), "Very Poor") == 0) passed++; else failed++;
    copyBoundedStr(smallBuf, sizeof(smallBuf), "MumbaiCity");
    if (strcmp(smallBuf, "Mumba") == 0 &&
        strcmp(computeTrendLabel(3, 120, 90), "Improving") == 0 &&
        strcmp(computeTrendLabel(2, 100, 102), "Stable") == 0) passed++; else failed++;

    printf("C Self-Tests: %d passed, %d failed\n", passed, failed);
    return failed == 0 ? 0 : 1;
}

/*
   runJsonCli():
   Routes command-line arguments passed by Server.java:
     argv[0] = program path
     argv[1] = "--json"
     argv[2] = subcommand ("report", "detail", "history", "alerts", "login", etc.)
     argv[3..] = parameters for that subcommand
*/
static int runJsonCli(int argc, char *argv[]) {
    const char *cmd;
    int id = 0, hours = 0, i;
    if (argc < 3) {
        printJsonError("Missing command.");
        return 1;
    }
    cmd = argv[2];

    if (strcmp(cmd, "report") == 0) {
        jsonReport(argc >= 4 ? argv[3] : NULL);
    } else if (strcmp(cmd, "detail") == 0 && argc >= 4) {
        if (!parseStrictInt(argv[3], &id)) {
            printf("{\"found\":false,\"error\":\"Invalid station ID.\"}\n");
        } else {
            jsonDetail(id);
        }
    } else if (strcmp(cmd, "history") == 0 && argc >= 4) {
        if (!parseStrictInt(argv[3], &id)) {
            printf("{\"found\":false,\"error\":\"Invalid station ID.\"}\n");
        } else {
            jsonHistory(id);
        }
    } else if (strcmp(cmd, "alerts") == 0) {
        jsonAlerts();
    } else if (strcmp(cmd, "login") == 0) {
        if (argc >= 4 && checkAuth(argv[3])) {
            printf("{\"ok\":true}\n");
        } else {
            printJsonError("Wrong password.");
        }
    } else if (strcmp(cmd, "industries") == 0) {
        if (argc < 4 || !checkAuth(argv[3])) printJsonError("Unauthorized.");
        else jsonIndustries();
    } else if (strcmp(cmd, "add-station") == 0 && argc >= 7) {
        if (!checkAuth(argv[3])) printJsonError("Unauthorized.");
        else if (!parseStrictInt(argv[4], &id)) printJsonError("Invalid numeric station ID.");
        else jsonAddStation(id, argv[5], argv[6]);
    } else if ((strcmp(cmd, "add-aqi") == 0 || strcmp(cmd, "edit-aqi") == 0) && argc >= 15) {
        if (!checkAuth(argv[3])) {
            printJsonError("Unauthorized.");
        } else if (!parseStrictInt(argv[4], &id) || !parseStrictInt(argv[6], &hours)) {
            printJsonError("Invalid numeric station ID or hours.");
        } else {
            float vals[8];
            for (i = 0; i < 8; i++) {
                if (!parseStrictFloat(argv[7 + i], &vals[i])) {
                    printJsonError("Invalid pollutant numeric value.");
                    return 0;
                }
            }
            jsonSaveAQI(strcmp(cmd, "edit-aqi") == 0, id, argv[5], hours, vals);
        }
    } else if (strcmp(cmd, "sync-batch") == 0 && argc >= 15) {
        int remaining = argc - 6;
        if (!checkAuth(argv[3])) {
            printJsonError("Unauthorized.");
        } else if (!parseStrictInt(argv[5], &hours) || remaining % 9 != 0) {
            printJsonError("Invalid sync-batch payload.");
        } else {
            jsonSyncBatch(argv[4], hours, remaining / 9, argv, 6);
        }
    } else if ((strcmp(cmd, "add-industry") == 0 || strcmp(cmd, "edit-industry") == 0) && argc >= 13) {
        float rate = 0.0f;
        if (!checkAuth(argv[3])) {
            printJsonError("Unauthorized.");
        } else if (!parseStrictInt(argv[4], &id) || !parseStrictFloat(argv[12], &rate)) {
            printJsonError("Invalid industry ID or penalty rate.");
        } else {
            float limits[5];
            for (i = 0; i < 5; i++) {
                if (!parseStrictFloat(argv[7 + i], &limits[i])) {
                    printJsonError("Invalid emission limit value.");
                    return 0;
                }
            }
            if (strcmp(cmd, "edit-industry") == 0) {
                jsonEditIndustry(id, argv[5], argv[6], limits, rate);
            } else {
                jsonAddIndustry(id, argv[5], argv[6], limits, rate);
            }
        }
    } else if (strcmp(cmd, "delete-station") == 0 && argc >= 5) {
        if (!checkAuth(argv[3])) printJsonError("Unauthorized.");
        else if (!parseStrictInt(argv[4], &id)) printJsonError("Invalid station ID.");
        else jsonDeleteStation(id);
    } else if (strcmp(cmd, "delete-industry") == 0 && argc >= 5) {
        if (!checkAuth(argv[3])) printJsonError("Unauthorized.");
        else if (!parseStrictInt(argv[4], &id)) printJsonError("Invalid industry ID.");
        else jsonDeleteIndustry(id);
    } else if (strcmp(cmd, "audit") == 0 && argc >= 11) {
        if (!checkAuth(argv[3])) {
            printJsonError("Unauthorized.");
        } else if (!parseStrictInt(argv[4], &id)) {
            printJsonError("Invalid industry ID.");
        } else {
            float measured[5];
            for (i = 0; i < 5; i++) {
                if (!parseStrictFloat(argv[6 + i], &measured[i])) {
                    printJsonError("Invalid measured emission value.");
                    return 0;
                }
            }
            jsonAudit(id, argv[5], measured);
        }
    } else {
        printJsonError("Unknown command or invalid arguments.");
        return 1;
    }
    return 0;
}

/*
   main(argc, argv):
   Entry point of the C program.
   - argc = number of command-line arguments passed (at least 1, the program name).
   - argv = array of argument strings.
   Supports 3 modes:
     1) `./aqi_system --test`        -> runs C unit self-tests and exits
     2) `./aqi_system --json <cmd>`  -> executes one JSON API command for Server.java
     3) `./aqi_system` (no args)     -> launches the interactive terminal menu
*/
int main(int argc, char *argv[]) {
    int choice;
    char pass[64];
    const char *expectedPass = getOfficialPassword();

    if (argc > 1 && strcmp(argv[1], "--test") == 0) {
        return runSelfTests();
    }

    /* Seed sample .DAT files if they don't exist yet */
    loadSampleData();

    if (argc > 1 && strcmp(argv[1], "--json") == 0) {
        return runJsonCli(argc, argv);
    }

    /* Interactive terminal menu loop (repeats until user chooses 3 = Exit) */
    do {
        printf("\n=============================================================\n");
        printf("      MUNICIPAL AQI & INDUSTRIAL EMISSION AUDITOR (v2)\n");
        printf("=============================================================\n");
        printf("1. Official / Govt Login\n");
        printf("2. Public / User Access\n");
        printf("3. Exit\n");
        choice = readIntPrompt("Choose option: ", 3);

        switch (choice) {
            case 1:
                printf("Enter Official Password: ");
                scanf("%63s", pass);
                if (strcmp(pass, expectedPass) == 0) {
                    officialMenu();
                } else {
                    printf("Wrong password! Opening Public Access.\n");
                    publicMenu();
                }
                break;
            case 2:
                publicMenu();
                break;
            case 3:
                printf("Thank you for using the Municipal AQI System.\n");
                break;
            default:
                printf("Invalid option.\n");
        }
    } while (choice != 3);

    return 0;
}