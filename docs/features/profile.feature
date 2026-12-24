Feature: My profile

  @R57
  Scenario: The first visit
    Given I have no saved profile
    When I open the dashboard
    Then it opens on the upload step of the Profile and criteria page

  @R58
  Scenario: I upload my résumé
    When I upload a PDF résumé
    Then the form shows the details it states
    And nothing is saved until I press Save profile

  @R59
  Scenario: I correct and confirm
    Given my résumé was read
    When I correct a value and press Save profile
    Then my profile holds what I confirmed

  @R60
  Scenario: The résumé cannot be read
    When the résumé cannot be read
    Then nothing is saved
    And I can try again or fill in the form by hand

  @R61
  Scenario: An ID number
    Given my résumé states a Social Security number
    When it is read
    Then the number is not in my profile
    And the page says a number was left out
